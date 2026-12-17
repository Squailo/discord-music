import { tr } from './i18n.ts';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AudioPlayerStatus, NoSubscriberBehavior, StreamType, VoiceConnectionStatus, createAudioPlayer, createAudioResource, entersState,
  type AudioResource, type VoiceConnection,
} from '@discordjs/voice';
import { log } from './log.ts';
import type { Resolver } from './resolver.ts';
import { BlockedError, UserError, errorText, type QueueItem, type RepeatMode, type Track } from './types.ts';
import type { AudioStream } from './ytdlp.ts';

const PREFETCH_MS = 30_000;
const MAX_QUEUE = 5000;
const MAX_FAILURES = 5;
const MAX_KEPT_MS = 3 * 3600_000;

/** Queue and playback for one server. Events: change, trackStart(item), trackEnd(item, playedMs), trackError(item, message), blocked(until), finished, gone. */
export class GuildPlayer extends EventEmitter {
  readonly guildId: string;
  private readonly resolver: Resolver;
  private readonly audio = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 250 } });
  connection: VoiceConnection | null = null;
  channelId: string | null = null;
  queue: QueueItem[] = [];
  current: QueueItem | null = null;
  repeat: RepeatMode = 'off';
  paused = false;
  loading = false;
  /** Set while YouTube refuses this connection and nothing saved is left to play. */
  waitingUntil: number | null = null;
  volume: number;
  private resource: AudioResource<number> | null = null;
  private stream: AudioStream | null = null;
  private next: { uid: string; stream: Promise<AudioStream> } | null = null;
  /** Bumped whenever the current track changes; stale async work compares against it and bails out. */
  private gen = 0;
  private failures = 0;
  private dead = false;
  private readonly ticker: NodeJS.Timeout;
  private loadTimer: NodeJS.Timeout | null = null;
  private waitTimer: NodeJS.Timeout | null = null;
  private announced = 0;
  /** Bytes of audio sent to Discord. */
  sent = 0;
  fromDisk = false;

  constructor(guildId: string, resolver: Resolver, volume = 80) {
    super();
    this.guildId = guildId;
    this.resolver = resolver;
    this.volume = volume;
    this.audio.on('stateChange', (old, now) => {
      if (now.status === AudioPlayerStatus.Playing && old.status === AudioPlayerStatus.Buffering) this.onStarted();
      if (now.status === AudioPlayerStatus.Idle && old.status !== AudioPlayerStatus.Idle) {
        const res = old.resource as AudioResource<number>;
        if (res.metadata === this.gen) void this.onEnded(res.playbackDuration);
      }
    });
    this.audio.on('error', (e) => log.warn(`audio player: ${e.message}`));
    this.ticker = setInterval(() => this.prefetch(), 1000);
  }

  get positionMs(): number { return this.resource?.playbackDuration ?? 0; }

  attach(connection: VoiceConnection | null, channelId: string) {
    this.channelId = channelId;
    if (connection && connection !== this.connection) {
      this.connection = connection;
      this.countTraffic(connection);
      connection.subscribe(this.audio);
      connection.on('error', (e) => log.warn(`voice connection: ${e.message}`));
      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        // A region move or channel drag reconnects by itself within moments; a kick does not.
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5000),
          ]);
        } catch {
          if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
        }
      });
      connection.on(VoiceConnectionStatus.Destroyed, () => {
        if (this.connection === connection) { this.connection = null; this.destroy(); }
      });
    }
    this.emit('change');
  }

  /** With "next", the tracks go to the front of the queue. */
  add(tracks: Track[], requestedBy: string, next = false, requesterId?: string): number {
    const room = MAX_QUEUE - this.queue.length;
    if (room <= 0) throw new UserError(tr('The queue is full ({0} tracks).', MAX_QUEUE));
    const items = tracks.slice(0, room).map((t) => ({ ...t, uid: randomUUID(), requestedBy, requesterId }));
    this.queue = next ? [...items, ...this.queue] : [...this.queue, ...items];
    if (!this.current) this.advance();
    else this.emit('change');
    return items.length;
  }

  /** Puts back an interrupted queue, ahead of anything added meanwhile. */
  restore(items: QueueItem[]) {
    this.queue = [...items, ...this.queue];
    if (!this.current) this.advance();
  }

  private open(item: QueueItem): Promise<AudioStream> {
    const keep = item.durationMs != null && item.durationMs <= MAX_KEPT_MS;
    return this.resolver.playable(item).then((url) => this.resolver.yt.stream(url, { keep }));
  }

  private countTraffic(c: VoiceConnection) {
    const prepare = c.prepareAudioPacket.bind(c);
    // 60 bytes: RTP, encryption and IP/UDP headers around every 20 ms packet.
    c.prepareAudioPacket = (b: Buffer) => { this.sent += b.length + 60; return prepare(b); };
  }

  private dropNext() {
    this.next?.stream.then((s) => s.kill(), () => {});
    this.next = null;
  }

  private release() {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    this.stream?.kill();
    this.stream = null;
    this.resource = null;
  }

  private advance() {
    const gen = ++this.gen;
    this.stopWaiting();
    this.release();
    const item = this.queue.shift() ?? null;
    this.current = item;
    this.paused = false;
    this.loading = !!item;
    if (!item) {
      this.dropNext();
      this.audio.stop(true);
      this.emit('change');
      this.emit('finished');
      return;
    }
    this.emit('change');
    void this.load(item, gen);
  }

  private async load(item: QueueItem, gen: number) {
    try {
      let pending: Promise<AudioStream>;
      if (this.next?.uid === item.uid) {
        pending = this.next.stream;
        this.next = null;
      } else {
        this.dropNext();
        this.audio.stop(true);
        pending = this.open(item);
      }
      const stream = await pending;
      if (gen !== this.gen) { stream.kill(); return; }
      this.stream = stream;
      this.fromDisk = stream.fromDisk;
      const res = createAudioResource(stream.pcm, { inputType: StreamType.Raw, inlineVolume: true, metadata: gen });
      res.volume!.setVolume(this.volume / 100);
      this.resource = res;
      this.loadTimer = setTimeout(() => {
        if (gen === this.gen && this.loading) void this.onEnded(0, tr('YouTube took too long to deliver the audio.'));
      }, 60_000);
      this.audio.play(res);
    } catch (e) {
      if (gen !== this.gen) return;
      if (e instanceof BlockedError) this.hold(item, e.until);
      else void this.onEnded(0, errorText(e));
    }
  }

  private onStarted() {
    if (!this.loading) return;
    this.loading = false;
    if (this.loadTimer) clearTimeout(this.loadTimer);
    if (this.paused) this.audio.pause(true);
    this.emit('change');
    if (this.current) this.emit('trackStart', this.current);
  }

  private async onEnded(playedMs: number, error?: string) {
    const gen = this.gen;
    const item = this.current;
    if (!item) return;
    // Give the downloader a moment to report why it produced nothing.
    if (!error && playedMs < 1000) await sleep(400);
    if (gen !== this.gen) return;
    if (this.stream?.blocked()) return this.hold(item, this.resolver.yt.blockedUntil);
    if (playedMs > 0) this.emit('trackEnd', item, playedMs);
    const failure = error ?? this.stream?.failure() ?? (playedMs < 200 ? tr('No audio was received.') : null);
    if (failure) {
      this.failures++;
      log.warn(`"${item.title}" failed: ${failure}`);
      this.emit('trackError', item, failure);
      if (this.failures >= MAX_FAILURES && this.queue.length) {
        this.emit('trackError', null, tr('Stopped after {0} tracks in a row failed.', MAX_FAILURES));
        this.queue = [];
      }
    } else {
      this.failures = 0;
      if (this.repeat === 'song') this.queue.unshift(item);
      else if (this.repeat === 'queue') this.queue.push(item);
    }
    this.advance();
  }

  /** YouTube refuses us: keep the queue, play what is already on disk, and try the rest later. */
  private hold(item: QueueItem, until: number) {
    this.queue.unshift(item);
    const i = this.queue.findIndex((t) => this.resolver.isSaved(t));
    if (this.announced !== until) { this.announced = until; this.emit('blocked', until, i >= 0); }
    if (i >= 0) {
      const [ready] = this.queue.splice(i, 1);
      this.queue.unshift(ready!);
      this.advance();
      return;
    }
    this.gen++;
    this.dropNext();
    this.release();
    this.current = null;
    this.loading = false;
    this.audio.stop(true);
    this.waitingUntil = until;
    this.waitTimer = setTimeout(() => this.advance(), Math.max(1000, until - Date.now() + 1000));
    this.emit('change');
  }
  private stopWaiting() {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.waitingUntil = null;
  }

  /** YouTube makes us wait a few seconds per download, so the next track is opened before this one ends. */
  private prefetch() {
    const { current, loading, paused } = this;
    const item = this.queue[0];
    if (!current?.durationMs || loading || paused || !item || this.repeat === 'song') return;
    if (this.next?.uid === item.uid || current.durationMs - this.positionMs > PREFETCH_MS) return;
    this.dropNext();
    const stream = this.open(item);
    stream.catch(() => { /* reported when the track's turn comes */ });
    this.next = { uid: item.uid, stream };
  }

  private need(): QueueItem {
    if (!this.current) throw new UserError(tr('Nothing is playing.'));
    return this.current;
  }

  skip(): QueueItem {
    const item = this.need();
    this.emit('trackEnd', item, this.positionMs);
    if (this.repeat === 'queue') this.queue.push(item);
    this.failures = 0;
    this.advance();
    return item;
  }

  pause() {
    this.need();
    if (this.paused) throw new UserError(tr('Playback is already paused.'));
    this.paused = true;
    this.audio.pause(true);
    this.emit('change');
  }

  resume() {
    this.need();
    if (!this.paused) throw new UserError(tr('Playback is not paused.'));
    this.paused = false;
    this.audio.unpause();
    this.emit('change');
  }

  /** Stops playback and empties the queue; the bot stays in the channel. */
  stop() {
    this.queue = [];
    if (this.current) this.emit('trackEnd', this.current, this.positionMs);
    if (this.current || this.waitingUntil) this.advance();
    else this.emit('change');
  }

  shuffle() {
    if (this.queue.length < 2) throw new UserError(tr('There are not enough tracks in the queue to shuffle.'));
    const q = [...this.queue];
    for (let i = q.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [q[i], q[j]] = [q[j]!, q[i]!];
    }
    this.queue = q;
    this.emit('change');
  }

  setRepeat(mode: RepeatMode) {
    this.repeat = mode;
    this.emit('change');
  }

  setVolume(v: number) {
    if (!Number.isFinite(v) || v < 0 || v > 100) throw new UserError(tr('Volume must be between 0 and 100.'));
    this.volume = Math.round(v);
    this.resource?.volume?.setVolume(this.volume / 100);
    this.emit('change');
  }

  remove(uid: string) {
    this.queue = this.queue.filter((t) => t.uid !== uid);
    this.emit('change');
  }

  private at(n: number): number {
    if (!Number.isInteger(n) || n < 1 || n > this.queue.length) throw new UserError(this.queue.length ? tr('Use a number from 1 to {0}.', this.queue.length) : tr('The queue is empty.'));
    return n - 1;
  }
  /** Positions are 1-based, as shown by !queue. */
  removeAt(n: number): QueueItem {
    const [t] = this.queue.splice(this.at(n), 1);
    this.emit('change');
    return t!;
  }
  move(from: number, to: number): QueueItem {
    const [a, b] = [this.at(from), this.at(to)];
    const [t] = this.queue.splice(a, 1);
    this.queue.splice(b, 0, t!);
    this.emit('change');
    return t!;
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    this.gen++;
    clearInterval(this.ticker);
    this.stopWaiting();
    this.queue = [];
    this.current = null;
    this.loading = false;
    this.dropNext();
    this.release();
    this.audio.stop(true);
    const c = this.connection;
    this.connection = null;
    if (c && c.state.status !== VoiceConnectionStatus.Destroyed) c.destroy();
    this.channelId = null;
    this.emit('gone');
  }
}
