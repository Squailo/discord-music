// A minimal local Discord: enough gateway + REST for the real discord.js client to log in and exchange messages.
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';

export const IDS = { bot: '100000000000000001', guild: '200000000000000001', text: '300000000000000001', voice: '300000000000000002', voice2: '300000000000000003', user: '400000000000000001', other: '400000000000000002', role: '200000000000000001' };
export const GOOD_TOKEN = 'fake-token-fake-token-fake.abcdef.only-for-tests-only-for-tests-only';
const user = (id: string, username: string, bot = false) => ({ id, username, discriminator: '0', global_name: username, avatar: null, bot });
const member = (u: object) => ({ user: u, roles: [], joined_at: '2024-01-01T00:00:00Z', deaf: false, mute: false, flags: 0 });

export class FakeDiscord {
  sent: any[] = [];
  deleted: string[] = [];
  callbacks: any[] = [];
  deletedReplies = 0;
  rejectIntents = false;
  identifies = 0;
  port = 0;
  private n = 500000000000000000n;
  private seq = 0;
  private socket: WebSocket | null = null;
  private server = http.createServer((q, s) => this.rest(q, s));
  private voice = new Map<string, string>();

  id() { return String(++this.n); }
  async listen() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as any).port;
    new WebSocketServer({ server: this.server }).on('connection', (ws) => {
      this.socket = ws;
      ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 40000 } }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.op === 1) ws.send(JSON.stringify({ op: 11 }));
        if (m.op === 2) {
          this.identifies++;
          if (this.rejectIntents) { ws.close(4014, 'Disallowed intent(s).'); return; }
          this.dispatch('READY', { v: 10, user: user(IDS.bot, 'DiscordMusic', true), guilds: [{ id: IDS.guild, unavailable: true }], session_id: 'x', resume_gateway_url: `ws://127.0.0.1:${this.port}`, application: { id: IDS.bot, flags: 0 } });
          this.dispatch('GUILD_CREATE', this.guild());
        }
        if (m.op === 6) this.dispatch('RESUMED', {});
      });
    });
    return this;
  }
  get options() { return { rest: { api: `http://127.0.0.1:${this.port}/api`, retries: 0 } }; }
  drop(code = 4000) { this.socket?.close(code); }
  close() { this.socket?.terminate(); this.server.closeAllConnections(); this.server.close(); }
  dispatch(t: string, d: object) { this.socket?.send(JSON.stringify({ op: 0, t, s: ++this.seq, d })); }

  private guild() {
    const ch = (id: string, name: string, type: number, position: number) => ({ id, name, type, position, permission_overwrites: [], nsfw: false, parent_id: null, user_limit: 0, bitrate: 64000 });
    return { id: IDS.guild, name: 'Test Server', icon: null, owner_id: IDS.user, member_count: 3, large: false, unavailable: false, joined_at: '2024-01-01T00:00:00Z', features: [], emojis: [], stickers: [], threads: [], stage_instances: [], guild_scheduled_events: [], soundboard_sounds: [], presences: [],
      roles: [{ id: IDS.role, name: '@everyone', permissions: String(0x7fffffffffffn & ~8n), position: 0, color: 0, colors: { primary_color: 0 }, hoist: false, managed: false, mentionable: false, flags: 0 }],
      channels: [ch(IDS.text, 'general', 0, 0), ch(IDS.voice, 'Lounge', 2, 1), ch(IDS.voice2, 'Gaming', 2, 2)],
      members: [member(user(IDS.bot, 'DiscordMusic', true)), member(user(IDS.user, 'Alex')), member(user(IDS.other, 'Sam'))],
      voice_states: [...this.voice].map(([u, c]) => this.voiceState(u, c)) };
  }
  private voiceState(u: string, c: string | null) { return { user_id: u, channel_id: c, guild_id: IDS.guild, session_id: 's' + u, deaf: false, mute: false, self_deaf: false, self_mute: false, self_video: false, suppress: false, request_to_speak_timestamp: null }; }
  setVoice(userId: string, channel: string | null) {
    if (channel) this.voice.set(userId, channel); else this.voice.delete(userId);
    this.dispatch('VOICE_STATE_UPDATE', { ...this.voiceState(userId, channel), member: member(user(userId, userId === IDS.user ? 'Alex' : 'Sam')) });
  }
  say(content: string, from = IDS.user) {
    const u = user(from, from === IDS.user ? 'Alex' : 'Sam');
    const { user: _, ...mem } = member(u);
    this.dispatch('MESSAGE_CREATE', { ...this.message(IDS.text, { content }), author: u, member: mem, guild_id: IDS.guild });
  }
  private message(channel: string, body: any) {
    return { id: this.id(), channel_id: channel, author: user(IDS.bot, 'DiscordMusic', true), content: '', timestamp: new Date().toISOString(), edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], pinned: false, type: 0, flags: 0, ...body };
  }
  component(message: any, customId: string, values?: string[], from = IDS.user) {
    this.dispatch('INTERACTION_CREATE', { id: this.id(), application_id: IDS.bot, type: 3, token: 'tok' + this.id(), version: 1, guild_id: IDS.guild, channel_id: IDS.text, channel: { id: IDS.text, type: 0, guild_id: IDS.guild, name: 'general' },
      member: { ...member(user(from, from === IDS.user ? 'Alex' : 'Sam')), permissions: '0' }, message, data: { custom_id: customId, component_type: values ? 3 : 2, values }, locale: 'en-US', entitlements: [], authorizing_integration_owners: {}, app_permissions: '0', attachment_size_limit: 1 });
  }

  private rest(q: http.IncomingMessage, s: http.ServerResponse) {
    let raw = '';
    q.on('data', (d) => { raw += d; });
    q.on('end', () => {
      const json = (o: unknown, code = 200) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
      const body = raw && (q.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw) : {};
      const url = (q.url ?? '').replace(/^\/api\/v\d+/, '').replace(/\?.*/, '');
      if (url === '/gateway/bot') {
        if (q.headers.authorization !== `Bot ${GOOD_TOKEN}`) return json({ message: '401: Unauthorized', code: 0 }, 401);
        return json({ url: `ws://127.0.0.1:${this.port}`, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 1000, max_concurrency: 1 } });
      }
      let m;
      if ((m = /^\/channels\/(\d+)\/messages$/.exec(url)) && q.method === 'POST') { const msg = this.message(m[1]!, body); this.sent.push(msg); return json(msg); }
      if ((m = /^\/channels\/\d+\/messages\/(\d+)$/.exec(url))) {
        if (q.method === 'DELETE') { this.deleted.push(m[1]!); s.writeHead(204); return s.end(); }
        const msg = this.sent.find((x) => x.id === m![1]); Object.assign(msg, body); return json(msg);
      }
      if (/\/interactions\/.*\/callback$/.test(url)) { this.callbacks.push(body); s.writeHead(204); return s.end(); }
      if (/\/webhooks\//.test(url)) { if (q.method === 'DELETE') { this.deletedReplies++; s.writeHead(204); return s.end(); } this.callbacks.push({ type: `webhook-${q.method}`, data: body }); return json(this.message(IDS.text, body)); }
      s.writeHead(204); s.end();
    });
  }
}

export async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
