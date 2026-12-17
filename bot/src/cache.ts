import fs from 'node:fs';
import path from 'node:path';
import { log } from './log.ts';
import { errorText } from './types.ts';

const NAME = /^[\w-]{11}\.audio$/;
export interface CacheInfo { enabled: boolean; limitMb: number; usedBytes: number; songs: number }

/** Songs kept on disk, named by video id. The file's modification time is "last played", which decides what goes first. */
export class AudioCache {
  private readonly dir: string;
  enabled = false;
  limitMb = 5120;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'songs');
    try { // leftovers of downloads that never finished
      for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.part')) fs.rmSync(path.join(this.dir, f), { force: true });
    } catch { /* nothing cached yet */ }
  }

  private file(id: string) { return path.join(this.dir, `${id}.audio`); }
  private list() {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir).filter((f) => NAME.test(f)); } catch { /* none */ }
    return names.flatMap((n) => {
      try { const s = fs.statSync(path.join(this.dir, n)); return [{ file: path.join(this.dir, n), size: s.size, used: s.mtimeMs }]; } catch { return []; }
    });
  }

  configure(enabled: boolean, limitMb: number) {
    this.enabled = enabled;
    this.limitMb = Math.min(1_000_000, Math.max(100, Math.round(limitMb) || 5120));
    this.trim();
  }
  has(id: string | null): boolean { return this.enabled && !!id && fs.existsSync(this.file(id)); }
  /** The path of a saved song, marking it as just played. */
  take(id: string | null): string | null {
    if (!id || !this.has(id)) return null;
    const now = new Date();
    try { fs.utimesSync(this.file(id), now, now); } catch { /* only affects the order of removal */ }
    return this.file(id);
  }
  /** Where to write a song while it downloads. Call done(true) once it is complete. */
  writer(id: string): { stream: fs.WriteStream; done: (complete: boolean) => void } {
    fs.mkdirSync(this.dir, { recursive: true });
    const part = path.join(this.dir, `${id}.${process.hrtime.bigint()}.part`);
    const stream = fs.createWriteStream(part);
    let failed = false;
    stream.on('error', (e) => { failed = true; log.warn(`Could not save a song: ${e.message}`); });
    return {
      stream,
      done: (complete) => {
        stream.once('close', () => {
          try {
            if (complete && !failed && this.enabled) { fs.renameSync(part, this.file(id)); this.trim(); } else fs.rmSync(part, { force: true });
          } catch (e) { log.warn(`Could not save a song: ${errorText(e)}`); fs.rmSync(part, { force: true }); }
        });
        if (complete) stream.end(); else stream.destroy();
      },
    };
  }
  private trim() {
    const all = this.list().sort((a, b) => a.used - b.used);
    let total = all.reduce((s, f) => s + f.size, 0);
    for (const f of all) {
      if (total <= this.limitMb * 1048576) break;
      try { fs.rmSync(f.file); total -= f.size; } catch { /* playing right now; next time */ }
    }
  }
  clear() { for (const f of this.list()) try { fs.rmSync(f.file); } catch { /* playing right now */ } }
  info(): CacheInfo {
    const all = this.list();
    return { enabled: this.enabled, limitMb: this.limitMb, usedBytes: all.reduce((s, f) => s + f.size, 0), songs: all.length };
  }
}
