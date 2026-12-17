import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Backend } from './backend.ts';
import type { BotOptions } from './bot.ts';
import { log, setLogSink } from './log.ts';
import { UserError, errorText } from './types.ts';
import { installYtDlp } from './ytdlp.ts';

/**
 * JSON lines over stdin/stdout, private to the parent process: no port is opened.
 *   in:  {id, method, params}    out: {id, result} | {id, error} | {event, data}
 */
export async function serve(options: Pick<BotOptions, 'client' | 'connectVoice'> = {}) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    const v = i > 0 ? process.argv[i + 1] : undefined;
    if (!v) throw new Error(`missing --${name}`);
    return path.resolve(v);
  };
  const dataDir = arg('data');
  const vendor = arg('vendor');
  const send = (o: object) => process.stdout.write(`${JSON.stringify(o)}\n`);
  setLogSink((level, message) => send({ event: 'log', data: { level, message, time: new Date().toISOString() } }));
  process.on('uncaughtException', (e) => { log.error(`Fatal: ${e.stack}`); setTimeout(() => process.exit(1), 100); });
  process.on('unhandledRejection', (e) => log.error(`Unhandled rejection: ${e instanceof Error ? e.stack : e}`));

  fs.mkdirSync(dataDir, { recursive: true });
  const yt = await installYtDlp(path.join(vendor, 'yt-dlp.exe'), dataDir, { ffmpeg: path.join(dataDir, 'bin', 'ffmpeg.exe'), node: process.execPath });
  const backend = new Backend(yt, dataDir, options);
  backend.on('state', (s) => send({ event: 'state', data: s }));
  backend.on('playlists', (l) => send({ event: 'playlists', data: l }));

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), 3000).unref();
    backend.flush();
    await backend.bot.stop().catch(() => {});
    backend.flush();
    process.exit(0);
  };
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    let req: { id: number; method: string; params?: Record<string, unknown> };
    try { req = JSON.parse(line); } catch { return; }
    if (req.method === 'shutdown') { await shutdown(); return; }
    try {
      send({ id: req.id, result: (await backend.call(req.method, req.params ?? {})) ?? null });
    } catch (e) {
      if (!(e instanceof UserError)) log.error(`${req.method}: ${e instanceof Error ? e.stack : e}`);
      send({ id: req.id, error: errorText(e) });
    }
  });
  rl.on('close', () => void shutdown()); // the desktop app is gone
  send({ event: 'ready', data: null });

  // Keep the YouTube engine current: shortly after start, then daily.
  const update = () => void backend.call('ytdlp.update', {}).catch((e) => log.warn(`YouTube engine update check failed: ${errorText(e)}`));
  setTimeout(update, 30_000).unref();
  setInterval(update, 24 * 3600_000).unref();
}
