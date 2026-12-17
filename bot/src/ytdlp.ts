import { tr } from './i18n.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import prism from 'prism-media';
import type { AudioCache } from './cache.ts';
import { log } from './log.ts';
import { BlockedError, UserError, errorText, type Resolved, type Track } from './types.ts';
import { videoUrl } from './urls.ts';

export interface Binaries { ytdlp: string; ffmpeg: string; node: string }

interface Entry {
  id?: string; title?: string | null; duration?: number | null;
  channel?: string | null; uploader?: string | null; artist?: string | null; live_status?: string | null;
}

/** Turns yt-dlp's stderr into one readable sentence. */
export function explain(stderr: string): string {
  const line = stderr.split('\n').filter((l) => l.startsWith('ERROR:')).at(-1) ?? '';
  const text = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/, '').trim();
  if (/confirm you.re not a bot/i.test(text)) return tr('YouTube is temporarily blocking requests from this network. Try again later.');
  if (/confirm your age|age.restricted/i.test(text)) return tr('This video is age-restricted.');
  if (/private video/i.test(text)) return tr('This video is private.');
  if (/country|region/i.test(text)) return tr('This video is blocked in your region.');
  if (/members.only|join this channel/i.test(text)) return tr('This video is for channel members only.');
  if (/unavailable|removed|does not exist|terminated/i.test(text)) return tr('This video or playlist is unavailable.');
  if (/getaddrinfo|resolve|timed out|connection/i.test(text)) return tr('Could not reach YouTube. Check the internet connection.');
  return text ? text.split('. ')[0]!.slice(0, 200) : tr('YouTube did not return any audio.');
}

const toTrack = (e: Entry): Track => ({
  title: e.title ?? 'Unknown title',
  artist: e.artist ?? e.channel ?? e.uploader ?? '',
  url: videoUrl(e.id!),
  provider: 'youtube',
  durationMs: e.duration ? Math.round(e.duration * 1000) : null,
  thumbnail: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
});

export interface AudioStream {
  /** Signed 16-bit little-endian, 48 kHz, stereo. */
  pcm: Readable;
  kill(): void;
  /** Set when the source failed; read after the stream ends. */
  failure(): string | null;
  /** The failure was YouTube refusing this connection, not a problem with the video. */
  blocked(): boolean;
  fromDisk: boolean;
}

export class YtDlp {
  readonly bin: Binaries;
  cache: AudioCache | null = null;
  /** Bytes of audio downloaded since the process started. */
  downloaded = 0;
  blockedUntil = 0;
  private strikes = 0;
  constructor(bin: Binaries) { this.bin = bin; }

  get canPlayLive(): boolean { return fs.existsSync(this.bin.ffmpeg); }

  private args(): string[] {
    return ['--ignore-config', '--no-warnings', '--no-js-runtimes', '--js-runtimes', `node:${this.bin.node}`,
      ...(this.canPlayLive ? ['--ffmpeg-location', this.bin.ffmpeg] : []), '--socket-timeout', '15'];
  }

  run(args: string[], timeoutMs = 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.bin.ytdlp, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
      const out: Buffer[] = [];
      let err = '';
      const timer = setTimeout(() => { killTree(p); reject(new UserError(tr('YouTube took too long to answer.'))); }, timeoutMs);
      p.stdout.on('data', (d) => out.push(d));
      p.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
      p.on('error', (e) => { clearTimeout(timer); reject(new UserError(tr('Could not start yt-dlp: {0}', e.message))); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(Buffer.concat(out).toString('utf8'));
        if (this.noteBlock(err)) return reject(new BlockedError(this.blockedUntil));
        log.warn(`yt-dlp exited with ${code}: ${err.trim().split('\n').at(-1) ?? ''}`);
        reject(new UserError(explain(err)));
      });
    });
  }

  async search(query: string, limit = 10): Promise<Track[]> {
    this.assertOpen();
    const q = query.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    if (!q) throw new UserError(tr('Type something to search for.'));
    const j = JSON.parse(await this.run([...this.args(), '--flat-playlist', '-J', '--', `ytsearch${limit}:${q}`]));
    return ((j?.entries ?? []) as Entry[]).filter((e) => e?.id && e.title && e.live_status !== 'is_upcoming').map(toTrack);
  }

  /** Official recordings from YouTube Music's song results: ids and titles only. */
  async songs(query: string, limit = 3): Promise<{ id: string; title: string }[]> {
    this.assertOpen();
    const url = `https://music.youtube.com/search?q=${encodeURIComponent(query.slice(0, 200))}#songs`;
    const j = JSON.parse(await this.run([...this.args(), '--flat-playlist', '--playlist-end', String(limit), '-J', '--', url]));
    return ((j?.entries ?? []) as Entry[]).filter((e) => e?.id && e.title).map((e) => ({ id: e.id!, title: e.title! }));
  }

  async video(url: string): Promise<Track> {
    this.assertOpen();
    const j = JSON.parse(await this.run([...this.args(), '--no-playlist', '-f', 'bestaudio/best', '-J', '--', url]));
    if (j?.live_status === 'is_live' && !this.canPlayLive) throw new UserError(tr('Live streams need an optional component. Install it in the app: Settings, Live streams.'));
    if (j?.live_status === 'is_upcoming') throw new UserError(tr('That stream has not started yet.'));
    return toTrack(j);
  }

  async playlist(url: string): Promise<Resolved> {
    this.assertOpen();
    const j = JSON.parse(await this.run([...this.args(), '--flat-playlist', '-J', '--', url], 180_000));
    if (!j) throw new UserError(tr('That playlist is private or does not exist.'));
    const entries = (j.entries ?? []) as Entry[];
    const ok = entries.filter((e) => e?.id && e.title && !/^\[(private|deleted) video\]$/i.test(e.title));
    const total = Math.max(j.playlist_count ?? 0, entries.length);
    return { kind: 'playlist', title: j.title ?? null, tracks: ok.map(toTrack), skipped: total - ok.length };
  }

  /**
   * Audio of a video as PCM, from disk when it was saved before. YouTube normally delivers Opus in WebM, which is
   * decoded in-process; FFmpeg only starts for anything else, such as live streams. The compressed audio is buffered,
   * so long pauses cannot drop the connection.
   */
  stream(url: string, opts: { keep?: boolean } = {}): AudioStream {
    const id = new URL(url).searchParams.get('v');
    const saved = this.cache?.take(id) ?? null;
    if (!saved) this.assertOpen();
    const out = new PassThrough({ highWaterMark: 192_000 });
    const buffer = new PassThrough({ highWaterMark: 64 * 1024 * 1024 });
    let failure: string | null = null;
    let killed = false;
    let ff: ChildProcess | null = null;
    let dl: ChildProcess | null = null;
    let store: ReturnType<AudioCache['writer']> | null = null;
    const fail = (m: string) => { if (!killed) { failure ??= m; out.end(); } };
    out.on('error', () => { /* closed early on skip */ });
    buffer.on('error', () => { /* closed early on skip */ });

    const decode = (first: Buffer) => {
      buffer.unshift(first);
      if (first.readUInt32BE(0) === 0x1a45dfa3) { // WebM
        const demux = new prism.opus.WebmDemuxer();
        const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
        demux.on('error', (e: Error) => fail(tr('The audio could not be read: {0}', e.message)));
        decoder.on('error', (e: Error) => fail(tr('The audio could not be decoded: {0}', e.message)));
        buffer.pipe(demux).pipe(decoder).pipe(out);
        return;
      }
      if (!this.canPlayLive) { fail(tr('This audio needs an optional component. Install it in the app: Settings, Live streams.')); return; }
      ff = spawn(this.bin.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      ff.on('error', (e) => fail(tr('Could not start the audio tools: {0}', e.message)));
      ff.stderr!.on('data', (d) => { if (!killed) log.warn(`ffmpeg: ${String(d).trim().slice(0, 300)}`); });
      ff.stdin!.on('error', () => { /* closed early on skip */ });
      buffer.pipe(ff.stdin!);
      ff.stdout!.pipe(out);
    };
    const sniff = () => {
      const first = buffer.read(4) as Buffer | null;
      if (first) { buffer.off('readable', sniff); decode(first); }
    };
    buffer.on('readable', sniff);

    if (saved) {
      const file = fs.createReadStream(saved);
      file.on('error', (e) => fail(tr('The saved song could not be read: {0}', e.message)));
      file.pipe(buffer);
    } else {
      dl = spawn(this.bin.ytdlp, [...this.args(), '--no-playlist', '--quiet', '-f', 'bestaudio[acodec=opus][ext=webm]/bestaudio/best', '-o', '-', '--', url],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      if (opts.keep && id && this.cache?.enabled) store = this.cache.writer(id);
      let err = '';
      let got = 0;
      dl.stderr!.on('data', (d) => { err = (err + d).slice(-8000); });
      dl.stdout!.on('data', (d: Buffer) => { got += d.length; this.downloaded += d.length; store?.stream.write(d); });
      dl.stdout!.on('error', () => { /* closed early on skip */ });
      dl.stdout!.pipe(buffer);
      dl.on('error', (e) => fail(tr('Could not start the audio tools: {0}', e.message)));
      dl.on('close', (code) => {
        store?.done(code === 0 && !killed && got > 0);
        if (killed) return;
        if (!code) { this.strikes = 0; if (!got) fail(tr('No audio was received.')); return; }
        log.warn(`audio download failed (${code}): ${err.trim().split('\n').at(-1) ?? ''}`);
        if (this.noteBlock(err)) blocked = true;
        fail(explain(err));
      });
    }
    let blocked = false;
    return {
      pcm: out,
      failure: () => failure,
      blocked: () => blocked,
      fromDisk: !!saved,
      kill() {
        if (killed) return;
        killed = true;
        if (dl) killTree(dl);
        ff?.kill();
        buffer.destroy();
        out.destroy();
      },
    };
  }

  private assertOpen() { if (Date.now() < this.blockedUntil) throw new BlockedError(this.blockedUntil); }
  /** Backs off for 30 minutes, then longer each time, when YouTube starts refusing this connection. */
  private noteBlock(stderr: string): boolean {
    if (!/confirm you.re not a bot|HTTP Error 429|Too Many Requests|rate.limited/i.test(stderr)) return false;
    if (Date.now() >= this.blockedUntil) {
      this.blockedUntil = Date.now() + Math.min(4 * 60, 30 * 2 ** this.strikes++) * 60_000;
      log.warn(`YouTube is blocking this connection. No requests until ${new Date(this.blockedUntil).toLocaleTimeString()}`);
    }
    return true;
  }

  async version(): Promise<string> { return (await this.run(['--ignore-config', '--version'])).trim(); }

  /** yt-dlp's own updater, which verifies checksums against its official releases. */
  async update(): Promise<string> {
    const out = await this.run(['--ignore-config', '--update-to', 'stable'], 180_000);
    return out.trim().split('\n').at(-1) ?? '';
  }
}

/** yt-dlp.exe is a one-file bundle: a launcher plus a child. Killing only the launcher would leave the child running. */
function killTree(p: ChildProcess) {
  if (!p.pid || p.exitCode !== null) return;
  if (process.platform !== 'win32') { p.kill(); return; }
  spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    .on('error', () => p.kill());
}

/**
 * yt-dlp needs frequent updates to keep up with YouTube, so it runs from the user-data
 * folder, where it can update itself. A newer version shipped by the installer wins.
 */
export async function installYtDlp(bundled: string, dataDir: string, bin: Omit<Binaries, 'ytdlp'>): Promise<YtDlp> {
  const local = path.join(dataDir, 'bin', 'yt-dlp.exe');
  const marker = `${local}.bundled`;
  const tag = String(fs.statSync(bundled).size) + ':' + String(Math.floor(fs.statSync(bundled).mtimeMs));
  const yt = new YtDlp({ ...bin, ytdlp: local });
  try {
    const seen = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    if (!fs.existsSync(local) || seen !== tag) {
      let copy = true;
      if (fs.existsSync(local)) {
        const [have, ship] = await Promise.all([yt.version().catch(() => ''), new YtDlp({ ...bin, ytdlp: bundled }).version()]);
        copy = ship > have;
      }
      fs.mkdirSync(path.dirname(local), { recursive: true });
      if (copy) fs.copyFileSync(bundled, local);
      fs.writeFileSync(marker, tag);
    }
    return yt;
  } catch (e) {
    log.warn(`Using the bundled yt-dlp: ${errorText(e)}`);
    return new YtDlp({ ...bin, ytdlp: bundled });
  }
}
