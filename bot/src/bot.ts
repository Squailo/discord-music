import { allowed, type Access, type Action } from './access.ts';
import { plural, tr } from './i18n.ts';
import type { Stats } from './stats.ts';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { VoiceConnectionStatus, entersState, joinVoiceChannel, type VoiceConnection } from '@discordjs/voice';
import {
  ActivityType, ChannelType, Client, Events, GatewayIntentBits, MessageFlags, Options, PermissionFlagsBits, escapeMarkdown,
  type ButtonInteraction, type ClientOptions, type GuildMember, type Message, type MessageCreateOptions, type StringSelectMenuInteraction, type VoiceBasedChannel,
} from 'discord.js';
import { addSecret, log } from './log.ts';
import { GuildPlayer } from './player.ts';
import type { Resolver } from './resolver.ts';
import { writeAtomic } from './files.ts';
import type { PlaylistStore } from './store.ts';
import { UserError, errorText, type Playlist, type QueueItem, type RepeatMode, type Track } from './types.ts';
import { looksLikeUrl } from './urls.ts';
import { HELP, cut, deleteView, embed, failEmbed, link, loadedEmbed, playerPanel, playlistView, blockedEmbed, playlistsView, queueView, safe, searchView, statsView } from './views.ts';

const LEAVE_AFTER_MS = 5 * 60_000;
const SEARCH_TTL_MS = 2 * 60_000;
/** A queue interrupted longer ago than this is forgotten. */
const RESUME_MS = 12 * 3600_000;

interface SavedQueue { channelId: string; textId: string | null; repeat: RepeatMode; queue: QueueItem[]; at: number }

export type BotStatus = 'offline' | 'connecting' | 'online' | 'reconnecting' | 'error';
export interface BotOptions {
  store: PlaylistStore;
  resolver: Resolver;
  dataDir: string;
  stats: Stats;
  access: () => Access;
  /** Test seams: point discord.js at a fake server and skip real voice. */
  client?: Partial<ClientOptions>;
  connectVoice?: (channel: VoiceBasedChannel) => Promise<VoiceConnection | null>;
}

const QUOTE = '"“”';

/** Splits arguments, honouring "quoted names". */
export function splitArgs(s: string): string[] {
  return [...s.matchAll(new RegExp(`[${QUOTE}]([^${QUOTE}]*)[${QUOTE}]|(\\S+)`, 'g'))].map((m) => m[1] ?? m[2]!);
}

/** For "!playlist remove NAME SONG": the quoted first argument, or the longest saved name the text starts with. */
export function splitNameAndRest(text: string, names: string[]): [string, string] {
  const unquote = (s: string) => s.trim().replace(new RegExp(`^[${QUOTE}](.*)[${QUOTE}]$`), '$1');
  const q = new RegExp(`^\\s*[${QUOTE}]([^${QUOTE}]+)[${QUOTE}]\\s+(.+)$`, 's').exec(text);
  if (q) return [q[1]!, unquote(q[2]!)];
  const t = text.trim();
  const hit = names.filter((n) => t.toLowerCase().startsWith(`${n.toLowerCase()} `)).sort((a, b) => b.length - a.length)[0];
  const i = hit ? hit.length : t.search(/\s/);
  return i < 0 ? [t, ''] : [t.slice(0, i), unquote(t.slice(i))];
}

const nextRepeat = (r: RepeatMode): RepeatMode => (r === 'off' ? 'song' : r === 'song' ? 'queue' : 'off');
const REPEAT_WORDS: Record<string, RepeatMode> = { off: 'off', song: 'song', track: 'song', one: 'song', queue: 'queue', all: 'queue' };

export class MusicBot extends EventEmitter {
  private readonly o: BotOptions;
  private client: Client | null = null;
  status: BotStatus = 'offline';
  error: string | null = null;
  private readonly players = new Map<string, GuildPlayer>();
  private readonly searches = new Map<string, { tracks: Track[]; userId: string; expires: number; next: boolean; spotify?: Track; timer: NodeJS.Timeout }>();
  private saved: Record<string, SavedQueue> = {};
  private people: Record<string, string> = {};
  private readonly queueFile: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private resuming = new Set<string>();
  private sentBefore = 0;
  private closing = false;
  readonly startedAt = Date.now();
  /** Where each server last used a command: announcements go there. */
  private readonly textChannels = new Map<string, string>();
  private readonly panels = new Map<string, Message>();
  private readonly leaveTimers = new Map<string, NodeJS.Timeout>();
  private readonly stateFile: string;
  private volumes: Record<string, number> = {};
  private retry: NodeJS.Timeout | null = null;
  private attempt = 0;
  /** Bumped on every start/stop so that late events from an old session are ignored. */
  private session = 0;

  constructor(o: BotOptions) {
    super();
    this.o = o;
    this.stateFile = path.join(o.dataDir, 'player-state.json');
    this.queueFile = path.join(o.dataDir, 'queue.json');
    try { const j = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); this.volumes = j.volumes ?? {}; this.people = j.people ?? {}; } catch { /* first run */ }
    try { this.saved = JSON.parse(fs.readFileSync(this.queueFile, 'utf8')); } catch { /* nothing was playing */ }
  }

  private saveState() {
    try { writeAtomic(this.stateFile, JSON.stringify({ volumes: this.volumes, people: this.people })); } catch (e) { log.warn(`Could not save the settings: ${errorText(e)}`); }
  }
  /** Names for the permissions list in the desktop app. */
  private meet(m: GuildMember | null) {
    if (!m || m.user.bot || this.people[m.id] === m.displayName) return;
    this.people[m.id] = m.displayName;
    this.saveState();
    this.changed();
  }

  // ---- interrupted queues -----------------------------------------------

  private saveQueues() {
    this.saveTimer ??= setTimeout(() => this.flush(), 3000);
  }
  /** Writes the queues now; also called right before the process ends. */
  flush() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try { writeAtomic(this.queueFile, JSON.stringify(this.saved)); } catch (e) { log.warn(`Could not save the queue: ${errorText(e)}`); }
  }
  private keepQueue(p: GuildPlayer) {
    if (this.closing || this.resuming.has(p.guildId)) return;
    const queue = p.current ? [p.current, ...p.queue] : p.queue;
    if (queue.length && p.channelId) this.saved[p.guildId] = { channelId: p.channelId, textId: this.textChannels.get(p.guildId) ?? null, repeat: p.repeat, queue, at: Date.now() };
    else delete this.saved[p.guildId];
    this.saveQueues();
  }
  /** Picks up where things were left, as soon as somebody is in that voice channel again. */
  private async resumeQueue(guildId: string) {
    const s = this.saved[guildId];
    if (!s || this.players.has(guildId) || this.resuming.has(guildId)) return;
    if (Date.now() - s.at > RESUME_MS) { delete this.saved[guildId]; this.saveQueues(); return; }
    const ch = this.client?.channels.cache.get(s.channelId);
    if (!ch?.isVoiceBased() || !ch.members.some((m) => !m.user.bot)) return;
    this.resuming.add(guildId);
    try {
      const p = await this.join(ch);
      if (s.textId) this.textChannels.set(guildId, s.textId);
      p.repeat = s.repeat;
      p.restore(s.queue);
      log.info(`Resumed a queue of ${s.queue.length}`);
      void this.announce(guildId, { embeds: [embed(tr('Back again'), tr('I kept the queue: {0}.', plural(s.queue.length)))] });
    } catch (e) { log.warn(`Could not resume the queue: ${errorText(e)}`); }
    finally { this.resuming.delete(guildId); }
  }

  private changed() { this.emit('change'); }
  private set(status: BotStatus, error: string | null = null) {
    this.status = status;
    this.error = error;
    this.changed();
  }

  // ---- connection -------------------------------------------------------

  async start(token: string): Promise<void> {
    if (this.client || this.retry) await this.stop();
    await this.connect(token, ++this.session);
  }

  private async connect(token: string, session: number) {
    addSecret(token);
    this.set('connecting');
    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      allowedMentions: { parse: [] },
      makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 25 }),
      ...this.o.client,
    });
    this.client = client;
    const live = () => this.client === client;
    client.on(Events.ClientReady, () => {
      if (!live()) return;
      this.attempt = 0;
      log.info(`Connected to Discord as ${client.user?.tag} (${plural(client.guilds.cache.size, 'server')})`);
      this.updateActivity();
      this.set('online');
      for (const g of Object.keys(this.saved)) void this.resumeQueue(g);
    });
    client.on(Events.ShardReconnecting, () => { if (live()) this.set('reconnecting'); });
    client.on(Events.ShardResume, () => { if (live()) this.set('online'); });
    client.on(Events.ShardReady, () => { if (live() && this.status === 'reconnecting') this.set('online'); });
    client.on(Events.ShardDisconnect, (e) => { if (live()) void this.lost(session, token, tr('Discord closed the connection (code {0}).', e.code), e.code); });
    client.on(Events.Invalidated, () => { if (live()) void this.lost(session, token, tr('The Discord session was invalidated.')); });
    client.on(Events.Error, (e) => log.warn(`discord: ${e.message}`));
    client.on(Events.Warn, (m) => log.warn(`discord: ${m}`));
    client.on(Events.GuildCreate, () => this.changed());
    client.on(Events.GuildDelete, (g) => { this.players.get(g.id)?.destroy(); this.changed(); });
    client.on(Events.GuildUpdate, () => this.changed());
    client.on(Events.ChannelCreate, () => this.changed());
    client.on(Events.ChannelDelete, () => this.changed());
    client.on(Events.ChannelUpdate, () => this.changed());
    client.on(Events.VoiceStateUpdate, (_, now) => { this.watchEmpty(now.guild.id); if (now.channelId) { this.meet(now.member); void this.resumeQueue(now.guild.id); } this.changed(); });
    client.on(Events.MessageCreate, (m) => void this.onMessage(m));
    client.on(Events.InteractionCreate, (i) => { if (i.isButton() || i.isStringSelectMenu()) void this.onInteraction(i); });
    try {
      await client.login(token);
    } catch (e) {
      const text = errorText(e);
      const code = (e as { code?: unknown }).code;
      if (code === 'TokenInvalid' || /invalid token/i.test(text)) await this.lost(session, token, '', 4004);
      else if (code === 'DisallowedIntents' || /disallowed intents/i.test(text)) await this.lost(session, token, '', 4014);
      else await this.lost(session, token, tr('Could not reach Discord: {0}', text));
    }
  }

  private async lost(session: number, token: string, reason: string, code?: number) {
    if (this.session !== session) return;
    this.session = ++session; // a disconnect event and a failed login can both report the same loss
    await this.close();
    if (this.session !== session) return;
    if (code === 4004) return this.fail(tr('Discord rejected the bot token. Copy it again from the Developer Portal and save it in Settings.'));
    if (code === 4014) return this.fail(tr('Turn on "Message Content Intent" for your bot in the Discord Developer Portal (Bot page), then start the bot again.'));
    const wait = Math.min(60, 5 * 2 ** this.attempt++);
    log.warn(`${reason} Retrying in ${wait}s`);
    this.set('reconnecting', reason);
    this.retry = setTimeout(() => { this.retry = null; void this.connect(token, session); }, wait * 1000);
  }
  private fail(message: string) { log.error(message); this.set('error', message); }

  private async close() {
    this.closing = true; // keeps the queues on disk for the next start
    for (const p of [...this.players.values()]) p.destroy();
    this.closing = false;
    for (const s of this.searches.values()) clearTimeout(s.timer);
    this.searches.clear();
    for (const t of this.leaveTimers.values()) clearTimeout(t);
    this.leaveTimers.clear();
    const c = this.client;
    this.client = null;
    if (!c) return;
    c.removeAllListeners();
    c.on('error', () => {});
    await c.destroy().catch(() => {});
  }

  async stop(): Promise<void> {
    this.session++;
    this.attempt = 0;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const was = this.status;
    await this.close();
    if (was !== 'offline') log.info('Disconnected from Discord');
    this.set('offline');
  }

  // ---- players and voice ------------------------------------------------

  private player(guildId: string): GuildPlayer {
    const existing = this.players.get(guildId);
    if (existing) return existing;
    const p = new GuildPlayer(guildId, this.o.resolver, this.volumes[guildId] ?? 80);
    this.players.set(guildId, p);
    p.on('change', () => {
      if ((this.volumes[guildId] ?? 80) !== p.volume) {
        this.volumes[guildId] = p.volume;
        this.saveState();
      }
      if (p.current) this.cancelLeave(guildId, 'idle');
      this.keepQueue(p);
      this.changed();
    });
    p.on('trackStart', (t: QueueItem) => { this.updateActivity(); void this.showPanel(p, t); });
    p.on('trackEnd', (t: QueueItem, ms: number) => this.o.stats.played(t, ms, p.fromDisk));
    p.on('blocked', (until: number) => void this.announce(guildId, { embeds: [blockedEmbed(until, p.queue.length)] }));
    p.on('trackError', (t: QueueItem | null, m: string) => { if (t) this.o.stats.failure(); void this.announce(guildId, { embeds: [failEmbed(t ? tr('Skipped **{0}**: {1}', safe(t.title), m) : m)] }); });
    p.on('finished', () => { this.updateActivity(); void this.dropPanel(guildId); this.scheduleLeave(guildId, 'idle'); });
    p.on('gone', () => {
      this.players.delete(guildId);
      this.sentBefore += p.sent;
      if (!this.closing) { delete this.saved[guildId]; this.saveQueues(); }
      this.cancelLeave(guildId, 'idle');
      this.cancelLeave(guildId, 'empty');
      void this.dropPanel(guildId);
      this.updateActivity();
      this.changed();
    });
    return p;
  }

  private async join(channel: VoiceBasedChannel): Promise<GuildPlayer> {
    const existing = this.players.get(channel.guild.id);
    if (existing?.channelId === channel.id) return existing;
    const me = channel.guild.members.me;
    const perms = me ? channel.permissionsFor(me) : null;
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
      throw new UserError(tr('I need permission to connect and speak in **{0}**.', escapeMarkdown(channel.name)));
    }
    if (channel.userLimit && channel.members.size >= channel.userLimit && !perms.has(PermissionFlagsBits.MoveMembers)) throw new UserError(tr('That voice channel is full.'));
    const connection = await (this.o.connectVoice ?? realConnect)(channel);
    const p = this.player(channel.guild.id);
    p.attach(connection, channel.id);
    log.info(`Joined voice channel "${channel.name}" in "${channel.guild.name}"`);
    return p;
  }

  /** Joins the member's channel. Refuses to pull the bot away from other listeners. */
  private async joinMember(member: GuildMember | null): Promise<GuildPlayer> {
    const ch = member?.voice.channel;
    if (!ch) throw new UserError(tr('Join a voice channel first.'));
    const p = this.players.get(ch.guild.id);
    if (p?.channelId && p.channelId !== ch.id && p.current && this.audience(p) > 0) throw new UserError(tr('I am already playing in <#{0}>.', p.channelId));
    return this.join(ch);
  }

  private audience(p: GuildPlayer): number {
    const ch = p.channelId ? this.client?.channels.cache.get(p.channelId) : null;
    return ch?.isVoiceBased() ? ch.members.filter((m) => !m.user.bot).size : 0;
  }

  /** Only people in the bot's voice channel may control it. */
  private control(member: GuildMember | null, guildId: string): GuildPlayer {
    const p = this.players.get(guildId);
    if (!p?.channelId) throw new UserError(tr('Nothing is playing.'));
    if (member?.voice.channelId !== p.channelId) throw new UserError(tr('Join <#{0}> to control the music.', p.channelId));
    return p;
  }

  /** Playlist permissions, as set in the desktop app. */
  private permit(action: Action, m: GuildMember | null, p?: Playlist) {
    const person = { id: m?.id ?? '', roles: m ? [...m.roles.cache.keys()] : [], admin: !!m?.permissions.has(PermissionFlagsBits.Administrator) };
    if (!allowed(this.o.access()[action], person, p?.createdBy)) {
      throw new UserError(action === 'play' ? tr('You do not have permission to play playlists.') : action === 'edit' ? tr('You do not have permission to create or edit playlists.') : tr('You do not have permission to remove songs from this playlist or delete it.'));
    }
  }

  private scheduleLeave(guildId: string, why: 'idle' | 'empty') {
    const k = `${guildId}:${why}`;
    if (this.leaveTimers.has(k)) return;
    this.leaveTimers.set(k, setTimeout(() => {
      this.leaveTimers.delete(k);
      log.info(`Left the voice channel (${why === 'idle' ? 'nothing playing' : 'nobody listening'})`);
      this.players.get(guildId)?.destroy();
    }, LEAVE_AFTER_MS));
  }
  private cancelLeave(guildId: string, why: 'idle' | 'empty') {
    const k = `${guildId}:${why}`;
    clearTimeout(this.leaveTimers.get(k));
    this.leaveTimers.delete(k);
  }
  private watchEmpty(guildId: string) {
    const p = this.players.get(guildId);
    if (!p) return;
    const here = this.client?.guilds.cache.get(guildId)?.members.me?.voice.channelId;
    if (here && p.channelId && here !== p.channelId) p.channelId = here; // dragged to another channel
    if (this.audience(p)) this.cancelLeave(guildId, 'empty');
    else this.scheduleLeave(guildId, 'empty');
  }

  private updateActivity() {
    const playing = [...this.players.values()].find((p) => p.current && !p.loading)?.current;
    this.client?.user?.setActivity(playing ? cut(playing.title, 120) : '!help', { type: ActivityType.Listening });
  }

  // ---- messages ---------------------------------------------------------

  private async announce(guildId: string, m: MessageCreateOptions): Promise<Message | null> {
    const ch = this.client?.channels.cache.get(this.textChannels.get(guildId) ?? '');
    if (!ch?.isSendable()) return null;
    return ch.send(m).catch((e) => { log.warn(`Could not send a message: ${errorText(e)}`); return null; });
  }
  private async dropPanel(guildId: string) {
    const m = this.panels.get(guildId);
    this.panels.delete(guildId);
    await m?.delete().catch(() => {});
  }
  private async showPanel(p: GuildPlayer, t: QueueItem) {
    await this.dropPanel(p.guildId);
    const m = await this.announce(p.guildId, playerPanel(p));
    if (!m) return;
    if (p.current?.uid === t.uid && !this.panels.has(p.guildId)) this.panels.set(p.guildId, m);
    else await m.delete().catch(() => {});
  }

  private async onMessage(m: Message) {
    if (m.author.bot || !m.inGuild()) return;
    const [, name, rest = ''] = /^!(\w+)\s*([\s\S]*)$/.exec(m.content) ?? [];
    if (!name) return;
    const cmd = name.toLowerCase();
    this.meet(m.member);
    try {
      await this.command(m, cmd, rest.trim());
    } catch (e) {
      if (!(e instanceof UserError)) log.error(`!${cmd} failed: ${e instanceof Error ? e.stack : e}`);
      const text = e instanceof UserError ? e.message : tr('Something went wrong. The log in the app has the details.');
      await m.reply({ embeds: [failEmbed(text)] }).catch((x) => log.warn(`Could not reply: ${errorText(x)}`));
    }
  }

  private async command(m: Message<true>, cmd: string, rest: string) {
    const gid = m.guildId;
    const remember = () => this.textChannels.set(gid, m.channelId);
    const say = (title: string, text?: string) => m.reply({ embeds: [embed(title, text)] });
    switch (cmd) {
      case 'play': case 'p': case 'search': case 'playnext': case 'pn': {
        const next = cmd === 'playnext' || cmd === 'pn';
        if (!rest) throw new UserError(tr('Tell me what to look for: `!{0} Aurora`', cmd));
        remember();
        if (!m.member?.voice.channel) throw new UserError(tr('Join a voice channel first.'));
        if (cmd === 'search' || !looksLikeUrl(rest.replace(/^</, ''))) {
          await m.channel.sendTyping().catch(() => {});
          const found = await this.o.resolver.yt.search(rest, 10);
          if (!found.length) throw new UserError(tr('No results for "{0}".', safe(rest, 60)));
          const id = this.rememberSearch(found, m.author.id, next);
          this.expire(id, await m.reply(searchView(id, found, rest)));
          return;
        }
        const wait = await say(tr('Loading link…'));
        try {
          const r = await this.o.resolver.fromUrl(rest.split(/\s+/)[0]!);
          if (r.kind === 'playlist') this.permit('play', m.member);
          const only = r.tracks[0]!;
          if (r.kind === 'track' && only.provider === 'spotify') { // no confident match: let them choose
            const found = await this.o.resolver.match(only);
            if (!found.sure && found.options.length) {
              const id = this.rememberSearch(found.options.slice(0, 10), m.author.id, next, only);
              await wait.edit(searchView(id, found.options.slice(0, 10), `${only.artist} - ${only.title}`));
              this.expire(id, wait);
              return;
            }
          }
          const p = await this.joinMember(m.member);
          const n = p.add(r.tracks, m.member.displayName, next, m.author.id);
          await wait.edit({ embeds: [loadedEmbed(r.kind, r.title, r.tracks, n, r.skipped, r.note)] });
        } catch (e) { await wait.delete().catch(() => {}); throw e; }
        return;
      }
      case 'skip': case 's': { remember(); await say(tr('Skipped'), link(this.control(m.member, gid).skip())); return; }
      case 'pause': this.control(m.member, gid).pause(); await say(tr('Paused')); return;
      case 'resume': case 'unpause': this.control(m.member, gid).resume(); await say(tr('Resumed')); return;
      case 'stop': this.control(m.member, gid).stop(); await say(tr('Stopped'), tr('The queue was cleared.')); return;
      case 'shuffle': { const p = this.control(m.member, gid); p.shuffle(); await say(tr('Queue shuffled'), plural(p.queue.length)); return; }
      case 'queue': case 'q': await m.reply(queueView(this.players.get(gid), (Number(rest) || 1) - 1)); return;
      case 'nowplaying': case 'np': await m.reply(playerPanel(this.players.get(gid))); return;
      case 'remove': case 'rm': { const p = this.control(m.member, gid); await say(tr('Removed from the queue'), link(p.removeAt(Number(rest)))); return; }
      case 'move': {
        const [a, b] = rest.split(/\s+/).map(Number);
        const p = this.control(m.member, gid);
        if (!a || !b) throw new UserError(tr('Use `!move 5 1` to move song 5 to position 1.'));
        await say(tr('Moved to position {0}', b), link(p.move(a, b)));
        return;
      }
      case 'stats': await m.reply(statsView(this.o.stats.summary(5))); return;
      case 'repeat': case 'loop': {
        const p = this.control(m.member, gid);
        const mode = rest ? REPEAT_WORDS[rest.toLowerCase()] : nextRepeat(p.repeat);
        if (!mode) throw new UserError(tr('Use `!repeat off`, `!repeat song` or `!repeat queue`.'));
        p.setRepeat(mode);
        await say(tr('Repeat: {0}', tr(mode)));
        return;
      }
      case 'volume': case 'vol': {
        const p = this.control(m.member, gid);
        if (rest) p.setVolume(/^\d{1,3}%?$/.test(rest) ? parseInt(rest, 10) : NaN);
        await say(tr('Volume: {0}%', p.volume));
        return;
      }
      case 'join': {
        remember();
        const p = await this.joinMember(m.member);
        if (!p.current) this.scheduleLeave(gid, 'idle');
        await say(tr('Joined'), `<#${p.channelId}>`);
        return;
      }
      case 'leave': case 'disconnect': this.control(m.member, gid).destroy(); await say(tr('Left the voice channel')); return;
      case 'playlists': await m.reply(playlistsView(this.o.store.all())); return;
      case 'playlist': case 'pl': remember(); await this.playlistCommand(m, rest); return;
      case 'help': await m.reply({ embeds: [embed(tr('Commands'), HELP.map(([c, d]) => `\`${c}\`\n${tr(d)}`).join('\n'))] }); return;
    }
  }

  private rememberSearch(tracks: Track[], userId: string, next = false, spotify?: Track): string {
    const id = randomUUID().slice(0, 8);
    this.searches.set(id, { tracks, userId, next, spotify, expires: Date.now() + SEARCH_TTL_MS, timer: setTimeout(() => this.forget(id), SEARCH_TTL_MS) });
    return id;
  }
  private forget(id: string) {
    clearTimeout(this.searches.get(id)?.timer);
    this.searches.delete(id);
  }
  /** Deletes the result list once its time is up, unless something was chosen. */
  private expire(id: string, m: Message) {
    const s = this.searches.get(id);
    if (!s) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { this.forget(id); void m.delete().catch(() => {}); }, SEARCH_TTL_MS);
  }

  private async playlistCommand(m: Message<true>, text: string) {
    const { store } = this.o;
    const [, sub = '', rest = ''] = /^(\S*)\s*([\s\S]*)$/.exec(text) ?? [];
    const name = splitArgs(rest).join(' ');
    const say = (title: string, body?: string) => m.reply({ embeds: [embed(title, body)] });
    const action = sub.toLowerCase();
    if (['create', 'show', 'play', 'delete', 'save'].includes(action) && !name) throw new UserError(tr('Which playlist? Example: `!playlist {0} Favourites`', action));
    switch (action) {
      case '': await m.reply(playlistsView(store.all())); return;
      case 'save': {
        this.permit('edit', m.member);
        const p = this.players.get(m.guildId);
        const tracks = p ? [...(p.current ? [p.current] : []), ...p.queue] : [];
        if (!tracks.length) throw new UserError(tr('Nothing is playing.'));
        const { added } = store.add(store.create(name, m.author.id).id, tracks);
        await say(tr('Playlist created'), tr('**{0}** now has {1}.', escapeMarkdown(name), plural(added)));
        return;
      }
      case 'create': this.permit('edit', m.member); await say(tr('Playlist created'), tr('**{0}**\nAdd music with `!playlist add NAME LINK`.', escapeMarkdown(store.create(name, m.author.id).name))); return;
      case 'show': await m.reply(playlistView(store.get(name))); return;
      case 'play': { const p = store.get(name); await say(tr('Playing "{0}"', p.name), await this.queuePlaylist(p, m.member)); return; }
      case 'delete': this.permit('remove', m.member, store.get(name)); await m.reply(deleteView(store.get(name), m.author.id)); return;
      case 'add': {
        this.permit('edit', m.member);
        const args = splitArgs(rest);
        const url = args.pop();
        if (!url || !args.length || !looksLikeUrl(url.replace(/^</, ''))) throw new UserError(tr('Use `!playlist add NAME LINK` with a YouTube or Spotify link.'));
        const p = store.get(args.join(' '));
        const wait = await say(tr('Loading link…'));
        try {
          const r = await this.o.resolver.fromUrl(url);
          const { added, duplicates } = store.add(p.id, r.tracks);
          const into = `**${escapeMarkdown(p.name)}**`;
          const lines = [added ? tr('{0} added to {1}.', r.kind === 'track' ? link(r.tracks[0]!) : plural(added), into) : tr('Already in {0}.', into)];
          if (added && duplicates) lines.push(tr('Skipped: {0}.', plural(duplicates, 'duplicate')));
          if (r.skipped) lines.push(tr('Skipped: {0}.', plural(r.skipped, 'unavailable track')));
          if (r.note) lines.push(r.note);
          await wait.edit({ embeds: [embed(added ? tr('Playlist updated') : tr('Nothing to add'), lines.join('\n'))] });
        } catch (e) { await wait.delete().catch(() => {}); throw e; }
        return;
      }
      case 'remove': {
        const [pl, song] = splitNameAndRest(rest, store.all().map((p) => p.name));
        if (!pl || !song) throw new UserError(tr('Use `!playlist remove NAME SONG`, where SONG is its number or title.'));
        this.permit('remove', m.member, store.get(pl));
        const t = store.removeSong(pl, song);
        await say(tr('Track removed'), tr('{0} was removed from **{1}**.', link(t), escapeMarkdown(store.get(pl).name)));
        return;
      }
      default: throw new UserError(tr('Use `!playlist create`, `add`, `remove`, `delete`, `play` or `show`. See `!help`.'));
    }
  }

  private async queuePlaylist(p: Playlist, member: GuildMember | null): Promise<string> {
    this.permit('play', member);
    if (!p.tracks.length) throw new UserError(tr('"{0}" is empty.', escapeMarkdown(p.name)));
    const player = await this.joinMember(member);
    return tr('{0} added to the queue.', plural(player.add(p.tracks, member!.displayName, false, member!.id)));
  }

  private async onInteraction(i: ButtonInteraction | StringSelectMenuInteraction) {
    try {
      if (!i.inCachedGuild()) return;
      const { store } = this.o;
      const [kind, a = '', b = '', c = ''] = i.customId.split(':');
      const member = i.member;
      this.meet(member);
      if (kind === 's' && i.isStringSelectMenu()) {
        const s = this.searches.get(a);
        if (!s || s.expires < Date.now()) { await i.update({ embeds: [embed(tr('This search expired'), tr('Use `!play NAME` to search again.'))], components: [] }); return; }
        if (s.userId !== i.user.id) throw new UserError(tr('Only the person who searched can choose.'));
        const t = s.tracks[Number(i.values[0])];
        if (!t) throw new UserError(tr('That result is no longer available.'));
        this.textChannels.set(i.guildId, i.channelId);
        await i.deferUpdate();
        const p = await this.joinMember(member);
        this.forget(a);
        const waiting = !!p.current;
        if (s.spotify) this.o.resolver.remember(s.spotify.url, t.url);
        p.add([s.spotify ?? t], member.displayName, s.next, i.user.id);
        await i.editReply({ embeds: [loadedEmbed('track', t.title, [t], 1, 0, waiting ? tr('Position {0} in the queue', s.next ? 1 : p.queue.length) : undefined)], components: [] });
      } else if (kind === 'cancel') {
        const s = this.searches.get(a);
        if (s && s.userId !== i.user.id) throw new UserError(tr('Only the person who searched can choose.'));
        this.forget(a);
        await i.deferUpdate();
        await i.deleteReply();
      } else if (kind === 'np') {
        const p = this.control(member, i.guildId);
        if (a === 'skip' || a === 'stop') { // the panel itself is replaced or removed
          await i.deferUpdate();
          if (a === 'skip') p.skip(); else p.stop();
          return;
        }
        if (a === 'pause') { if (p.paused) p.resume(); else p.pause(); }
        else if (a === 'shuffle') p.shuffle();
        else if (a === 'repeat') p.setRepeat(nextRepeat(p.repeat));
        await i.update(playerPanel(p));
      } else if (kind === 'q') await i.update(queueView(this.players.get(i.guildId), Number(a)));
      else if (kind === 'pls') await i.update(playlistsView(store.all(), Number(a)));
      else if (kind === 'pl' && a === 'open' && i.isStringSelectMenu()) await i.update(playlistView(store.get(i.values[0]!)));
      else if (kind === 'pl' && a === 'page') await i.update(playlistView(store.get(b), Number(c)));
      else if (kind === 'pl' && a === 'play') {
        this.textChannels.set(i.guildId, i.channelId);
        const p = store.get(b);
        await i.deferReply();
        try { await i.editReply({ embeds: [embed(tr('Playing "{0}"', p.name), await this.queuePlaylist(p, member))] }); }
        catch (e) { await i.deleteReply().catch(() => {}); throw e; }
      } else if (kind === 'pl' && (a === 'del' || a === 'keep')) {
        if (c !== i.user.id) throw new UserError(tr('Only the person who asked can confirm this.'));
        if (a === 'del') this.permit('remove', member, store.get(b));
        const p = a === 'del' ? store.delete(b) : store.get(b);
        await i.update({ embeds: [embed(a === 'del' ? tr('Playlist deleted') : tr('Playlist kept'), `**${escapeMarkdown(p.name)}**`)], components: [] });
      }
    } catch (e) {
      if (!(e instanceof UserError)) log.error(`Interaction failed: ${e instanceof Error ? e.stack : e}`);
      const body = { embeds: [failEmbed(e instanceof UserError ? e.message : tr('Something went wrong. The log in the app has the details.'))], flags: MessageFlags.Ephemeral as const };
      await (i.deferred || i.replied ? i.followUp(body) : i.reply(body)).catch(() => {});
    }
  }

  // ---- desktop app ------------------------------------------------------

  private online(): Client<true> {
    if (!this.client?.isReady()) throw new UserError(tr('The bot is offline. Start it first.'));
    return this.client;
  }

  /** Where desktop playback goes: the given channel, the one in use, or the busiest one. */
  private async desktopPlayer(channelId?: string | null): Promise<GuildPlayer> {
    const client = this.online();
    if (!channelId) {
      const active = [...this.players.values()].find((p) => p.channelId);
      if (active) return active;
    }
    const voice = [...client.channels.cache.values()].filter((c): c is VoiceBasedChannel => c.isVoiceBased());
    const humans = (c: VoiceBasedChannel) => c.members.filter((m) => !m.user.bot).size;
    const target = channelId ? voice.find((c) => c.id === channelId) : voice.filter((c) => humans(c) > 0).sort((x, y) => humans(y) - humans(x))[0];
    if (!target) throw new UserError(channelId ? 'That voice channel no longer exists.' : 'Join a voice channel in Discord, or choose one in the app, and try again.');
    return this.join(target);
  }

  async desktopPlay(tracks: Track[], channelId?: string | null): Promise<number> {
    if (!tracks.length) throw new UserError(tr('There is nothing to play.'));
    return (await this.desktopPlayer(channelId)).add(tracks, tr('Desktop app'));
  }

  desktopControl(action: string, guildId: string, value?: unknown) {
    this.online();
    const p = this.players.get(guildId);
    if (!p) throw new UserError(tr('Nothing is playing.'));
    switch (action) {
      case 'pause': p.pause(); return;
      case 'resume': p.resume(); return;
      case 'skip': p.skip(); return;
      case 'stop': p.stop(); return;
      case 'shuffle': p.shuffle(); return;
      case 'repeat': if (value !== 'off' && value !== 'song' && value !== 'queue') throw new UserError(tr('Unknown repeat mode.')); p.setRepeat(value); return;
      case 'volume': p.setVolume(Number(value)); return;
      case 'remove': p.remove(String(value)); return;
      case 'leave': p.destroy(); return;
      default: throw new UserError(tr('Unknown control.'));
    }
  }

  /** Audio bytes sent to Discord by the current players. */
  sentBytes(): number { return this.sentBefore + [...this.players.values()].reduce((s, p) => s + p.sent, 0); }

  snapshot() {
    const c = this.client?.isReady() ? this.client : null;
    return {
      status: this.status,
      error: this.error,
      startedAt: this.startedAt,
      blockedUntil: this.o.resolver.yt.blockedUntil > Date.now() ? this.o.resolver.yt.blockedUntil : null,
      people: Object.entries(this.people).map(([id, name]) => ({ id, name })),
      ping: c && c.ws.ping >= 0 ? Math.round(c.ws.ping) : null,
      user: c ? { id: c.user.id, name: c.user.username, avatar: c.user.displayAvatarURL({ size: 64 }) } : null,
      guilds: c ? [...c.guilds.cache.values()].map((g) => ({
        id: g.id,
        name: g.name,
        roles: [...g.roles.cache.values()].filter((r) => r.id !== g.id && !r.managed).sort((x, y) => y.position - x.position).map((r) => ({ id: r.id, name: r.name })),
        channels: [...g.channels.cache.values()]
          .filter((x): x is VoiceBasedChannel & { rawPosition: number } => x.type === ChannelType.GuildVoice || x.type === ChannelType.GuildStageVoice)
          .sort((x, y) => x.rawPosition - y.rawPosition)
          .map((x) => ({ id: x.id, name: x.name, listeners: x.members.filter((m) => !m.user.bot).size })),
      })) : [],
      players: [...this.players.values()].filter((p) => p.channelId).map((p) => ({
        guildId: p.guildId, channelId: p.channelId, current: p.current, positionMs: p.positionMs, paused: p.paused, loading: p.loading, waitingUntil: p.waitingUntil,
        volume: p.volume, repeat: p.repeat, queue: p.queue.slice(0, 200), queueLength: p.queue.length,
      })),
    };
  }
}

async function realConnect(channel: VoiceBasedChannel): Promise<VoiceConnection> {
  const c = joinVoiceChannel({ channelId: channel.id, guildId: channel.guild.id, adapterCreator: channel.guild.voiceAdapterCreator, selfDeaf: true });
  try {
    await entersState(c, VoiceConnectionStatus.Ready, 20_000);
    return c;
  } catch {
    if (c.state.status !== VoiceConnectionStatus.Destroyed) c.destroy();
    throw new UserError(tr('Could not connect to the voice channel. Try again in a moment.'));
  }
}
