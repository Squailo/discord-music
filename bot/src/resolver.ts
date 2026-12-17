import { tr } from './i18n.ts';
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './files.ts';
import type { Spotify } from './spotify.ts';
import { UserError, type Resolved, type Track } from './types.ts';
import { parseUrl, videoUrl } from './urls.ts';
import type { YtDlp } from './ytdlp.ts';

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const words = (s: string) => norm(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
/** "Song - Remastered 2011", "Song (feat. X)" and "Song" are the same title for matching purposes. */
const core = (s: string) => s.replace(/\s+[-–]\s+.*(remaster|version|edit|mix|live|en vivo).*$/i, '').replace(/[([](feat|ft|with|con|remaster)[^)\]]*[)\]]/gi, '').trim();
const VARIANTS = ['live', 'en vivo', 'cover', 'karaoke', 'remix', 'sped up', 'slowed', '8d', 'reaction', 'nightcore', 'instrumental'];
/** At or above this score a match is right for all practical purposes. */
export const SURE = 10;
const MAX_MATCHES = 5000;

/** Right length first, then title words, the artist's own channel, and search rank. */
export function score(want: Track, r: Track, rank: number): number {
  const title = norm(r.title);
  const w = words(core(want.title));
  let s = -rank * 0.5;
  if (w.length) s += 6 * (w.filter((x) => title.includes(x)).length / w.length);
  if (want.durationMs && r.durationMs) {
    const off = Math.abs(want.durationMs - r.durationMs) / 1000;
    s += off <= 3 ? 6 : off <= 10 ? 4 : off <= 30 ? 0 : -6;
  }
  const artist = norm(want.artist.split(',')[0] ?? '').trim();
  if (artist) { if (norm(r.artist).includes(artist)) s += 2; else if (!title.includes(artist)) s -= 3; }
  for (const v of VARIANTS) if (title.includes(v) && !norm(want.title).includes(v)) s -= 5;
  return s;
}
export function ranked(want: Track, results: Track[]): { track: Track; score: number }[] {
  return results.map((track, i) => ({ track, score: score(want, track, i) })).sort((a, b) => b.score - a.score);
}

export class Resolver {
  readonly yt: YtDlp;
  readonly spotify: Spotify;
  private readonly file: string | null;
  private matches = new Map<string, string>();

  constructor(yt: YtDlp, spotify: Spotify, dataDir?: string) {
    this.yt = yt;
    this.spotify = spotify;
    this.file = dataDir ? path.join(dataDir, 'spotify-matches.json') : null;
    if (this.file) try { this.matches = new Map(Object.entries(JSON.parse(fs.readFileSync(this.file, 'utf8')))); } catch { /* first run */ }
  }

  async fromUrl(raw: string): Promise<Resolved> {
    const p = parseUrl(raw);
    if (p.type === 'yt-video') {
      const t = await this.yt.video(p.url);
      return { kind: 'track', title: t.title, tracks: [t], skipped: 0,
        note: p.alsoPlaylist ? tr('That link points to one video inside a playlist. To load the whole playlist, use its `playlist?list=` link.') : undefined };
    }
    if (p.type === 'yt-playlist') {
      const r = await this.yt.playlist(p.url);
      if (!r.tracks.length) throw new UserError(tr('That playlist has no playable videos.'));
      return r;
    }
    return this.spotify.resolve(p.type.slice(3) as 'track', p.id);
  }

  /** Remembers which video a Spotify track plays, so it is only ever looked up once. */
  remember(spotifyUrl: string, video: string) {
    this.matches.delete(spotifyUrl);
    this.matches.set(spotifyUrl, video);
    while (this.matches.size > MAX_MATCHES) this.matches.delete(this.matches.keys().next().value!);
    if (this.file) writeAtomic(this.file, JSON.stringify(Object.fromEntries(this.matches)));
  }

  /** True when the track can play without contacting YouTube. */
  isSaved(t: Track): boolean {
    const url = t.provider === 'youtube' ? t.url : this.matches.get(t.url);
    return !!url && !!this.yt.cache?.has(new URL(url).searchParams.get('v'));
  }

  /**
   * Finds a Spotify track on YouTube. The official recording from YouTube Music wins when its title and length agree;
   * otherwise the best of a normal search. "sure" is false when nothing matched convincingly.
   */
  async match(t: Track): Promise<{ url: string; sure: boolean; options: Track[] }> {
    const known = this.matches.get(t.url);
    if (known) return { url: known, sure: true, options: [] };
    const query = `${t.artist.split(',')[0]} ${core(t.title)}`;
    const [songs, results] = await Promise.all([this.yt.songs(query).catch(() => []), this.yt.search(query, 8)]);
    const want = words(core(t.title));
    const official = songs.find((s) => want.length && want.every((w) => norm(s.title).includes(w)) && !VARIANTS.some((v) => norm(s.title).includes(v) && !norm(t.title).includes(v)));
    if (official) {
      const info = await this.yt.video(videoUrl(official.id)).catch(() => null);
      if (info && score(t, info, 0) >= SURE) { this.remember(t.url, info.url); return { url: info.url, sure: true, options: [] }; }
    }
    const list = ranked(t, results);
    if (!list.length) throw new UserError(tr('No matching audio was found on YouTube.'));
    const sure = list[0]!.score >= SURE;
    if (sure) this.remember(t.url, list[0]!.track.url);
    return { url: list[0]!.track.url, sure, options: list.map((x) => x.track) };
  }

  /** The YouTube URL to play for a track. */
  async playable(t: Track): Promise<string> {
    return t.provider === 'youtube' ? t.url : t.playUrl ?? (await this.match(t)).url;
  }
}
