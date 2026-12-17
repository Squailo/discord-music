import { tr } from './i18n.ts';
import { EventEmitter } from 'node:events';
import { MusicBot, type BotOptions } from './bot.ts';
import { addSecret, log } from './log.ts';
import { Resolver } from './resolver.ts';
import { Spotify } from './spotify.ts';
import { PlaylistStore } from './store.ts';
import { UserError, type Track } from './types.ts';
import { parseUrl } from './urls.ts';
import { AudioCache } from './cache.ts';
import path from 'node:path';
import { installLive } from './live.ts';
import { setLang } from './i18n.ts';
import { PrefStore } from './prefs.ts';
import { Stats } from './stats.ts';
import type { YtDlp } from './ytdlp.ts';

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > 2000) throw new UserError(tr('Missing {0}.', what));
  return v;
};
const opt = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Search results come back from the UI; re-validate the link before it reaches the store or player. */
function trackFrom(v: unknown): Track {
  const t = (v ?? {}) as Partial<Track>;
  const u = parseUrl(str(t.url, 'track'));
  if (u.type !== 'yt-video' && u.type !== 'sp-track') throw new UserError(tr('That is not a track.'));
  return {
    title: str(t.title, 'title'),
    artist: String(t.artist ?? ''),
    url: u.url,
    provider: u.type === 'yt-video' ? 'youtube' : 'spotify',
    durationMs: typeof t.durationMs === 'number' ? t.durationMs : null,
    thumbnail: typeof t.thumbnail === 'string' && t.thumbnail.startsWith('https://') ? t.thumbnail : null,
  };
}

/** Everything the desktop app can ask for. Events: state, playlists. */
export class Backend extends EventEmitter {
  readonly store: PlaylistStore;
  readonly bot: MusicBot;
  readonly resolver: Resolver;
  private readonly yt: YtDlp;
  private queued: NodeJS.Timeout | null = null;
  private readonly prefs: PrefStore;
  private readonly cache: AudioCache;
  readonly stats: Stats;
  private seen = { down: 0, up: 0, at: Date.now() };
  private speed = { down: 0, up: 0 };

  constructor(yt: YtDlp, dataDir: string, options: Pick<BotOptions, 'client' | 'connectVoice'> = {}) {
    super();
    this.yt = yt;
    this.store = new PlaylistStore(dataDir);
    this.resolver = new Resolver(yt, new Spotify(), dataDir);
    this.prefs = new PrefStore(dataDir);
    this.stats = new Stats(dataDir);
    this.cache = yt.cache = new AudioCache(dataDir);
    this.apply();
    this.bot = new MusicBot({ store: this.store, resolver: this.resolver, dataDir, stats: this.stats, access: () => this.prefs.value.access, ...options });
    setInterval(() => this.measure(), 2000).unref();
    this.store.on('change', () => this.emit('playlists', this.store.all()));
    this.bot.on('change', () => {
      this.queued ??= setTimeout(() => { this.queued = null; this.emit('state', this.bot.snapshot()); }, 50);
    });
  }

  private apply() {
    const { language, cache } = this.prefs.value;
    setLang(language);
    this.cache.configure(cache.enabled, cache.limitMb);
  }
  private measure() {
    const now = { down: this.yt.downloaded, up: this.bot.sentBytes(), at: Date.now() };
    const s = (now.at - this.seen.at) / 1000 || 1;
    const d = { down: now.down - this.seen.down, up: now.up - this.seen.up };
    this.speed = { down: d.down / s, up: d.up / s };
    this.stats.traffic(d.down, d.up);
    this.seen = now;
  }
  /** Saves everything still in memory; called before the process ends. */
  flush() { this.measure(); this.stats.save(); this.bot.flush(); }

  private view() { return { ...this.prefs.value, songs: this.cache.info(), live: this.yt.canPlayLive }; }

  async call(method: string, p: Record<string, unknown>): Promise<unknown> {
    const { store, bot, resolver, yt } = this;
    switch (method) {
      case 'prefs': return this.view();
      case 'prefs.set': this.prefs.set(p); this.apply(); return this.view();
      case 'cache.clear': this.cache.clear(); return this.view();
      case 'live.install': await installLive(path.dirname(yt.bin.ffmpeg)); return this.view();
      case 'stats': return { ...this.stats.summary(), speed: this.speed, songsOnDisk: this.cache.info(), startedAt: bot.startedAt };
      case 'stats.reset': this.stats.reset(); return null;
      case 'state': return bot.snapshot();
      case 'bot.start': void bot.start(str(p.token, 'bot token')); return null;
      case 'bot.stop': return bot.stop();
      case 'spotify.configure': addSecret(opt(p.secret)); resolver.spotify.configure(opt(p.id), opt(p.secret)); return null;
      case 'spotify.test': return resolver.spotify.testCredentials();
      case 'search': return yt.search(str(p.query, 'search text'), 15);
      case 'playlists': return store.all();
      case 'playlist.create': return store.create(str(p.name, 'name'));
      case 'playlist.rename': return store.rename(str(p.id, 'playlist'), str(p.name, 'name'));
      case 'playlist.delete': store.delete(str(p.id, 'playlist')); return null;
      case 'playlist.removeTrack': store.removeById(str(p.id, 'playlist'), str(p.trackId, 'track')); return null;
      case 'playlist.addUrl': {
        const pl = store.get(str(p.id, 'playlist'));
        const r = await resolver.fromUrl(str(p.url, 'link'));
        const { added, duplicates } = store.add(pl.id, r.tracks);
        return { added, duplicates, skipped: r.skipped, note: r.note ?? null };
      }
      case 'playlist.addTrack': {
        const { added, duplicates } = store.add(str(p.id, 'playlist'), [trackFrom(p.track)]);
        return { added, duplicates, skipped: 0, note: null };
      }
      case 'play.playlist': {
        const pl = store.get(str(p.id, 'playlist'));
        const from = p.trackId ? Math.max(0, pl.tracks.findIndex((t) => t.id === p.trackId)) : 0;
        return bot.desktopPlay(pl.tracks.slice(from), opt(p.channelId));
      }
      case 'play.track': return bot.desktopPlay([trackFrom(p.track)], opt(p.channelId));
      case 'play.url': {
        const r = await resolver.fromUrl(str(p.url, 'link'));
        return { added: await bot.desktopPlay(r.tracks, opt(p.channelId)), skipped: r.skipped, note: r.note ?? null };
      }
      case 'control': bot.desktopControl(str(p.action, 'action'), str(p.guildId, 'server'), p.value); return null;
      case 'ytdlp.version': return yt.version();
      case 'ytdlp.update': log.info(`YouTube engine: ${await yt.update()}`); return yt.version();
      default: throw new UserError(tr('Unknown request: {0}', method));
    }
  }
}
