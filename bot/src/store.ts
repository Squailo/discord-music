import { tr } from './i18n.ts';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './files.ts';
import { log } from './log.ts';
import { UserError, type Playlist, type SavedTrack, type Track } from './types.ts';

const MAX_TRACKS = 5000;
const key = (s: string) => s.trim().toLowerCase();

/** The single owner of playlists.json. Emits "change" after every saved edit. */
export class PlaylistStore extends EventEmitter {
  private readonly file: string;
  private lists: Playlist[] = [];

  constructor(dir: string) {
    super();
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'playlists.json');
    this.lists = this.load();
  }

  private load(): Playlist[] {
    let found = false;
    for (const f of [this.file, `${this.file}.bak`]) {
      if (!fs.existsSync(f)) continue;
      found = true;
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (!Array.isArray(j?.playlists)) throw new Error('unexpected format');
        if (f !== this.file) log.warn('playlists.json was damaged; restored the previous version');
        return j.playlists;
      } catch (e) { log.error(`Could not read ${path.basename(f)}: ${(e as Error).message}`); }
    }
    // Never silently overwrite data we failed to understand.
    if (found && fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.damaged-${Date.now()}`);
    return [];
  }

  private commit(next: Playlist[]) {
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    writeAtomic(this.file, JSON.stringify({ version: 1, playlists: next }, null, 1));
    this.lists = next;
    this.emit('change');
  }

  private replace(p: Playlist, change: Partial<Playlist>): Playlist {
    const updated = { ...p, ...change, updatedAt: new Date().toISOString() };
    this.commit(this.lists.map((x) => (x.id === p.id ? updated : x)));
    return updated;
  }

  all(): Playlist[] { return [...this.lists].sort((a, b) => a.name.localeCompare(b.name)); }
  byName(name: string): Playlist | undefined { return this.lists.find((p) => key(p.name) === key(name)); }

  /** Finds by id or by name (case-insensitive). */
  get(ref: string): Playlist {
    const p = this.lists.find((x) => x.id === ref) ?? this.byName(ref);
    if (!p) throw new UserError(tr('There is no playlist called "{0}".', ref.slice(0, 60)));
    return p;
  }

  private checkName(raw: string, self?: string): string {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name) throw new UserError(tr('The playlist needs a name.'));
    if (name.length > 60) throw new UserError(tr('Playlist names can have up to 60 characters.'));
    if (/["\u201c\u201d]/.test(name)) throw new UserError(tr('Playlist names cannot contain quotation marks.'));
    if (/https?:\/\//i.test(name)) throw new UserError(tr('A playlist name cannot be a link.'));
    const clash = this.byName(name);
    if (clash && clash.id !== self) throw new UserError(tr('A playlist called "{0}" already exists.', clash.name));
    return name;
  }

  create(name: string, createdBy?: string): Playlist {
    const now = new Date().toISOString();
    const p: Playlist = { id: randomUUID(), name: this.checkName(name), createdAt: now, updatedAt: now, createdBy, tracks: [] };
    this.commit([...this.lists, p]);
    return p;
  }

  rename(ref: string, name: string): Playlist {
    const p = this.get(ref);
    return this.replace(p, { name: this.checkName(name, p.id) });
  }

  delete(ref: string): Playlist {
    const p = this.get(ref);
    this.commit(this.lists.filter((x) => x.id !== p.id));
    return p;
  }

  add(ref: string, tracks: Track[]): { playlist: Playlist; added: number; duplicates: number } {
    const p = this.get(ref);
    const seen = new Set(p.tracks.map((t) => t.url));
    const fresh: SavedTrack[] = [];
    for (const t of tracks) {
      if (seen.has(t.url)) continue;
      seen.add(t.url);
      fresh.push({ id: randomUUID(), addedAt: new Date().toISOString(), title: t.title, artist: t.artist, url: t.url, provider: t.provider, durationMs: t.durationMs, thumbnail: t.thumbnail });
    }
    if (p.tracks.length + fresh.length > MAX_TRACKS) throw new UserError(tr('A playlist can hold up to {0} tracks.', MAX_TRACKS));
    const playlist = fresh.length ? this.replace(p, { tracks: [...p.tracks, ...fresh] }) : p;
    return { playlist, added: fresh.length, duplicates: tracks.length - fresh.length };
  }

  removeById(ref: string, trackId: string): SavedTrack {
    const p = this.get(ref);
    const t = p.tracks.find((x) => x.id === trackId);
    if (!t) throw new UserError(tr('That track is no longer in the playlist.'));
    this.replace(p, { tracks: p.tracks.filter((x) => x.id !== trackId) });
    return t;
  }

  /** SONG is a 1-based position, a URL, or part of the title. Ambiguous text is refused rather than guessed. */
  removeSong(ref: string, song: string): SavedTrack {
    const p = this.get(ref);
    const s = song.trim();
    if (!p.tracks.length) throw new UserError(tr('"{0}" is empty.', p.name));
    if (/^#?\d+$/.test(s)) {
      const t = p.tracks[Number(s.replace('#', '')) - 1];
      if (t) return this.removeById(p.id, t.id);
    }
    const exact = p.tracks.filter((t) => t.url === s || key(t.title) === key(s));
    const hits = exact.length ? exact : p.tracks.filter((t) => key(`${t.artist} ${t.title}`).includes(key(s)));
    if (!hits.length) throw new UserError(tr('No track in "{0}" matches "{1}".', p.name, s.slice(0, 60)));
    if (hits.length > 1) throw new UserError(tr('{0} tracks match "{1}". Use the track number from `!playlist show {2}`.', hits.length, s.slice(0, 60), p.name));
    return this.removeById(p.id, hits[0]!.id);
  }
}
