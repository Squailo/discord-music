import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './files.ts';
import { log } from './log.ts';
import { errorText, type QueueItem } from './types.ts';

interface Counted { name: string; plays: number; ms: number; url?: string; thumbnail?: string | null }
interface Day { down: number; up: number; ms: number; plays: number }
interface Data { since: string; days: Record<string, Day>; songs: Record<string, Counted>; artists: Record<string, Counted>; people: Record<string, Counted>; fromDisk: number; fromWeb: number; failed: number }

const MAX_KEYS = 2000;
const KEEP_DAYS = 400;
const empty = (): Data => ({ since: new Date().toISOString(), days: {}, songs: {}, artists: {}, people: {}, fromDisk: 0, fromWeb: 0, failed: 0 });
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Listening history and traffic, kept as small totals in one file. Written at most once a minute. */
export class Stats {
  private readonly file: string;
  private d: Data = empty();
  private timer: NodeJS.Timeout | null = null;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'stats.json');
    try { this.d = { ...empty(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch { /* first run */ }
  }

  private dirty() { this.timer ??= setTimeout(() => this.save(), 60_000); this.timer.unref(); }
  save() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try { writeAtomic(this.file, JSON.stringify(this.d)); } catch (e) { log.warn(`Could not save the statistics: ${errorText(e)}`); }
  }
  private today(): Day {
    const k = dayKey();
    if (!this.d.days[k]) {
      this.d.days[k] = { down: 0, up: 0, ms: 0, plays: 0 };
      for (const old of Object.keys(this.d.days).sort().slice(0, -KEEP_DAYS)) delete this.d.days[old];
    }
    return this.d.days[k]!;
  }
  traffic(down: number, up: number) {
    if (!down && !up) return;
    const t = this.today();
    t.down += down;
    t.up += up;
    this.dirty();
  }
  private count(map: Record<string, Counted>, key: string, name: string, ms: number, play: boolean, extra: Partial<Counted> = {}) {
    if (!key) return;
    const c = map[key] ??= { name, plays: 0, ms: 0 };
    Object.assign(c, extra, { name });
    if (play) c.plays++;
    c.ms += ms;
    const keys = Object.keys(map);
    if (keys.length > MAX_KEYS) for (const k of keys.sort((a, b) => map[a]!.plays - map[b]!.plays).slice(0, 200)) delete map[k];
  }
  /** A track counts as played after 30 seconds or half its length, so skipping around does not inflate the totals. */
  played(t: QueueItem, ms: number, fromDisk: boolean) {
    const play = ms >= Math.min(30_000, (t.durationMs ?? 60_000) / 2);
    const day = this.today();
    day.ms += ms;
    if (play) { day.plays++; if (fromDisk) this.d.fromDisk++; else this.d.fromWeb++; }
    this.count(this.d.songs, t.url, t.title, ms, play, { url: t.url, thumbnail: t.thumbnail });
    this.count(this.d.artists, t.artist.split(',')[0]!.trim().toLowerCase(), t.artist.split(',')[0]!.trim(), ms, play);
    this.count(this.d.people, t.requesterId ?? t.requestedBy, t.requestedBy, ms, play);
    this.dirty();
  }
  failure() { this.d.failed++; this.dirty(); }
  reset() { this.d = empty(); this.dirty(); this.save(); }

  summary(limit = 10) {
    const top = (m: Record<string, Counted>) => Object.values(m).filter((c) => c.plays).sort((a, b) => b.plays - a.plays || b.ms - a.ms).slice(0, limit);
    const month = dayKey().slice(0, 7);
    const sum = (days: Day[]) => days.reduce((s, x) => ({ down: s.down + x.down, up: s.up + x.up, ms: s.ms + x.ms, plays: s.plays + x.plays }), { down: 0, up: 0, ms: 0, plays: 0 });
    return {
      since: this.d.since, songs: top(this.d.songs), artists: top(this.d.artists), people: top(this.d.people),
      fromDisk: this.d.fromDisk, fromWeb: this.d.fromWeb, failed: this.d.failed,
      today: this.d.days[dayKey()] ?? { down: 0, up: 0, ms: 0, plays: 0 },
      month: sum(Object.entries(this.d.days).filter(([k]) => k.startsWith(month)).map(([, v]) => v)),
      total: sum(Object.values(this.d.days)),
    };
  }
}
