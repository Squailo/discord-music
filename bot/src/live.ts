import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { UserError, errorText } from './types.ts';
import { tr } from './i18n.ts';

const BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';

/** FFmpeg is only needed for live streams, so it is an optional download from its official build, checked by SHA-256. */
export async function installLive(dir: string): Promise<void> {
  const tmp = path.join(dir, 'ffmpeg-download');
  try {
    const get = async (f: string) => { const r = await fetch(`${BASE}/${f}`, { signal: AbortSignal.timeout(900_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; };
    const sums = (await (await get('checksums.sha256')).text()).split('\n').map((l) => l.trim().split(/\s+\*?/));
    const [want, name] = sums.filter(([, n]) => /^ffmpeg-n[\d.]+-latest-win64-lgpl-[\d.]+\.zip$/.test(n ?? '')).sort((a, b) => a[1]!.localeCompare(b[1]!, 'en', { numeric: true })).at(-1) ?? [];
    if (!want || !name) throw new Error('no build available');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const zip = path.join(tmp, 'ffmpeg.zip');
    const hash = createHash('sha256');
    const out = fs.createWriteStream(zip);
    for await (const chunk of (await get(name)).body!) { hash.update(chunk); if (!out.write(chunk)) await new Promise((r) => out.once('drain', r)); }
    await new Promise<void>((r, j) => { out.on('error', j); out.end(r); });
    if (hash.digest('hex') !== want) throw new Error('checksum mismatch');
    const inner = `${name.replace(/\.zip$/, '')}/bin/ffmpeg.exe`;
    await promisify(execFile)(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp, inner], { windowsHide: true });
    fs.copyFileSync(path.join(tmp, inner), path.join(dir, 'ffmpeg.exe'));
  } catch (e) { throw new UserError(tr('Could not install live stream support: {0}', errorText(e))); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
