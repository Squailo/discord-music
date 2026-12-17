// Real YouTube and Spotify, real audio pipeline, real discord.js; only Discord itself is simulated.
// Needs `node scripts/fetch-vendor.mjs` and internet access.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { StreamType, createAudioResource } from '@discordjs/voice';
import { Backend } from '../src/backend.ts';
import { YtDlp } from '../src/ytdlp.ts';
import { FakeDiscord, GOOD_TOKEN, IDS, until } from './fake-discord.ts';

const vendor = path.resolve(import.meta.dirname, '../../vendor');
const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-bin-'));
const yt = new YtDlp({ ytdlp: path.join(vendor, 'yt-dlp.exe'), ffmpeg: path.join(dir0, 'ffmpeg.exe'), node: path.join(vendor, 'node.exe') });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-live-'));
let d: FakeDiscord;
let b: Backend;
const snap = () => b.bot.snapshot();
const player = () => snap().players[0];
const last = () => d.sent.at(-1);
const text0 = (m: any) => JSON.stringify(m?.embeds ?? '');
const text = (m: any) => JSON.stringify(m?.embeds ?? '');
/** Sends a command and waits for a bot message matching the pattern. */
async function cmd(content: string, pattern: RegExp, ms = 60000) {
  const from = d.sent.length;
  d.say(content);
  return until(`${content} -> ${pattern}`, () => d.sent.slice(from).find((m) => pattern.test(text(m))), ms);
}
const PL = 'https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI';

before(async () => {
  d = await new FakeDiscord().listen();
  b = new Backend(yt, dir, { client: d.options, connectVoice: async () => null });
  await b.call('prefs.set', { language: 'en', cache: { enabled: true, limitMb: 500 } });
});
after(async () => { await b.bot.stop(); d.close(); setTimeout(() => process.exit(), 500).unref(); });

test('a wrong token gives a clear error', async () => {
  await b.call('bot.start', { token: 'wrong.token.value' });
  await until('error', () => snap().status === 'error');
  assert.match(snap().error!, /rejected the bot token/);
});
test('missing Message Content intent gives a clear error', async () => {
  d.rejectIntents = true;
  await b.call('bot.start', { token: GOOD_TOKEN });
  await until('error', () => snap().status === 'error');
  assert.match(snap().error!, /Message Content Intent/);
  d.rejectIntents = false;
});
test('login, then automatic recovery when the connection drops', async () => {
  await b.call('bot.start', { token: GOOD_TOKEN });
  await until('online', () => snap().status === 'online');
  assert.equal(snap().guilds[0]!.channels.length, 2);
  d.drop();
  await until('reconnecting', () => snap().status !== 'online');
  await until('online again', () => snap().status === 'online', 30000);
});
test('!play needs a voice channel', async () => { await cmd('!play Aurora', /Join a voice channel first/); });
test('!play Aurora: search, select, real playback', async () => {
  d.setVoice(IDS.user, IDS.voice);
  const m = await cmd('!play Aurora', /Results for/);
  const menu = m.components[0].components[0];
  assert.equal(menu.options.length, 10);
  d.component(m, menu.custom_id, ['0'], IDS.other);
  await until('refusal for another user', () => d.callbacks.find((c) => /Only the person who searched/.test(JSON.stringify(c))));
  d.component(m, menu.custom_id, ['0']);
  await until('playing', () => player()?.current && !player()!.loading && player()!.positionMs > 1500, 60000);
  await until('panel', () => /Now playing/.test(text(last())));
});
test('pause, resume, volume, repeat, controls from outside the channel', async () => {
  await cmd('!pause', /Paused/);
  const at = player()!.positionMs;
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok(player()!.positionMs - at < 100, 'position must not move while paused');
  await cmd('!pause', /already paused/);
  await cmd('!resume', /Resumed/);
  await until('moving again', () => player()!.positionMs > at + 500);
  await cmd('!volume 35', /35%/);
  await cmd('!volume 900', /between 0 and 100/);
  await cmd('!repeat queue', /Repeat: queue/);
  await cmd('!repeat off', /Repeat: off/);
  const from = d.sent.length;
  d.say('!skip', IDS.other);
  await until('refused', () => d.sent.slice(from).find((m) => /to control the music/.test(text(m))));
});
test('a full YouTube playlist goes into the queue', async () => {
  const before = player()!.queueLength;
  d.say(`!play ${PL}`);
  await until('loaded', () => d.sent.find((m) => /Playlist loaded/.test(text(m)) && /182 tracks/.test(text(m))), 60000);
  assert.equal(player()!.queueLength - before, 182);
  const q = await cmd('!queue', /Page 1\/19/);
  d.component(q, q.components[0].components[1].custom_id);
  await until('page 2', () => d.callbacks.find((c) => /Page 2\/19/.test(JSON.stringify(c))));
  const order = player()!.queue.map((t) => t.uid).join();
  await cmd('!shuffle', /shuffled/);
  assert.notEqual(player()!.queue.map((t) => t.uid).join(), order);
  const now = player()!.current!.uid;
  await cmd('!skip', /Skipped/);
  assert.notEqual(player()!.current!.uid, now);
  await cmd('!stop', /Stopped/);
  assert.equal(player()!.current, null);
  assert.equal(player()!.queueLength, 0);
});
test('Spotify track and playlist', async () => {
  d.say('!play https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  await until('spotify audio', () => player()?.current?.provider === 'spotify' && player()!.positionMs > 1000, 90000);
  assert.equal(player()!.current!.title, 'Never Gonna Give You Up');
  const r = await b.resolver.fromUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
  assert.ok(r.tracks.length >= 40, `${r.tracks.length} tracks`);
  await cmd('!stop', /Stopped/);
});
test('unavailable video and bad links are explained', async () => {
  await cmd('!play https://www.youtube.com/watch?v=aaaaaaaaaaa', /unavailable/i);
  await cmd('!play https://example.com/x', /Unsupported link/);
});
test('playlist commands, menus and sync with the desktop', async () => {
  const events: any[] = [];
  b.on('playlists', (l) => events.push(l));
  await cmd('!playlists', /No playlists yet/);
  await cmd('!playlist create Road Trip', /Playlist created/);
  assert.equal(events.at(-1)[0].name, 'Road Trip');
  const { id } = await b.call('playlist.create', { name: 'From Desktop' }) as any;
  await b.call('playlist.rename', { id, name: 'Renamed' });
  d.say('!playlist add Road Trip https://youtu.be/dQw4w9WgXcQ');
  await until('added', () => b.store.get('Road Trip').tracks.length === 1, 60000);
  d.say('!playlist add "Road Trip" https://youtu.be/dQw4w9WgXcQ');
  await until('duplicate', () => d.sent.find((m) => /Already in/.test(text(m))), 60000);
  await b.call('playlist.addUrl', { id: 'Road Trip', url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' });
  const list = await cmd('!playlists', /Renamed[\s\S]*Road Trip/);
  d.component(list, 'pl:open', [b.store.get('Road Trip').id]);
  await until('opened', () => d.callbacks.find((c) => /Never Gonna/.test(JSON.stringify(c)) && /pl:play/.test(JSON.stringify(c))));
  await cmd('!playlist show Nope', /no playlist called/);
  await cmd('!playlist play Renamed', /is empty/);
  await cmd('!playlist play Road Trip', /2 tracks added/);
  await until('playing', () => player()!.positionMs > 500, 60000);
  await cmd('!playlist remove Road Trip 2', /Track removed/);
  const del = await cmd('!playlist delete Renamed', /cannot be undone/);
  d.component(del, del.components[0].components[0].custom_id);
  await until('deleted', () => !b.store.byName('Renamed'));
  await cmd('!leave', /Left/);
  assert.equal(snap().players.length, 0);
});
test('desktop playback joins the busiest channel', async () => {
  await b.call('play.playlist', { id: 'Road Trip' });
  assert.equal(player()!.channelId, IDS.voice);
  await until('playing', () => player()!.positionMs > 500, 60000);
  await b.call('control', { action: 'stop', guildId: IDS.guild });
});
test('next track is preloaded: no gap, repeat song works', async () => {
  // A 19 second video (the first one on YouTube) twice, then once more on repeat.
  await b.call('play.url', { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
  await b.call('play.url', { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
  const first = player()!.current!.uid;
  await until('first playing', () => player()!.positionMs > 500, 60000);
  await until('second current', () => player()!.current && player()!.current!.uid !== first, 40000);
  const t0 = Date.now();
  await until('second audible', () => player()!.positionMs > 0 && !player()!.loading, 60000);
  const gap = Date.now() - t0;
  console.log(`gap between tracks: ${gap} ms`);
  assert.ok(gap < 1500);
  await b.call('control', { action: 'repeat', guildId: IDS.guild, value: 'song' });
  const second = player()!.current!.uid;
  let top = 0;
  await until('restarted', () => { const p = player()!.positionMs; if (p < top - 5000) return true; top = Math.max(top, p); return false; }, 40000);
  assert.equal(player()!.current!.uid, second);
  await b.call('control', { action: 'stop', guildId: IDS.guild });
});
test('search results can be cancelled', async () => {
  const m = await cmd('!search Aurora', /Results for/);
  d.component(m, m.components[1].components[0].custom_id);
  await until('list deleted', () => d.deletedReplies > 0);
  d.component(m, m.components[0].components[0].custom_id, ['0']);
  await until('expired', () => d.callbacks.find((c) => /search expired/.test(JSON.stringify(c))));
});
test('a saved song starts at once and plays through a YouTube block; the rest waits', async () => {
  await b.call('play.url', { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
  await until('saved', () => b.resolver.yt.cache!.info().songs > 0 && player()!.positionMs > 300, 60000);
  await b.call('control', { action: 'stop', guildId: IDS.guild });
  const pl = await b.call('playlist.create', { name: 'Mixed' }) as any;
  const tr = (id: string, title: string) => ({ title, artist: 'x', url: `https://www.youtube.com/watch?v=${id}`, provider: 'youtube', durationMs: 19000, thumbnail: null });
  await b.call('playlist.addTrack', { id: pl.id, track: tr('kJQP7kiw5Fk', 'Not saved') });
  await b.call('playlist.addTrack', { id: pl.id, track: tr('jNQXAC9IVRw', 'Saved') });
  b.resolver.yt.blockedUntil = Date.now() + 25000;
  const t0 = Date.now();
  await b.call('play.playlist', { id: pl.id });
  await until('saved song playing', () => player()!.current?.title === 'Saved' && player()!.positionMs > 100, 5000);
  console.log(`saved song audible after ${Date.now() - t0} ms`);
  await cmd('!play something new', /temporarily blocking/);
  await b.call('control', { action: 'skip', guildId: IDS.guild });
  await until('waiting', () => player()!.waitingUntil);
  assert.equal(player()!.queueLength, 1);
  await cmd('!queue', /Not saved/);
  await until('resumes by itself', () => player()!.current?.title === 'Not saved' && player()!.positionMs > 300, 60000);
});
test('queue editing and saving it as a playlist', async () => {
  await b.call('play.playlist', { id: 'Mixed' });
  d.say('!playnext https://youtu.be/dQw4w9WgXcQ');
  await until('next', () => /Rick Astley/.test(player()!.queue[0]?.title ?? ''), 60000);
  await cmd('!move 1 3', /position 3/);
  assert.match(player()!.queue[2]!.title, /Rick Astley/);
  await cmd('!remove 1', /Removed from the queue/);
  await cmd('!remove 99', /number from 1 to 2/);
  await cmd('!playlist save Tonight', /now has/);
  assert.ok(b.store.get('Tonight').tracks.length >= 2);
});
test('permissions set in the desktop app apply in Discord', async () => {
  d.setVoice(IDS.other, IDS.voice);
  const from = () => d.sent.length;
  await b.call('prefs.set', { access: { play: { who: 'chosen', ids: [IDS.user] }, edit: { who: 'admins', ids: [] }, remove: { who: 'owner', ids: [] } } });
  for (const [text, re] of [['!playlist play Tonight', /permission to play/], [`!play ${PL}`, /permission to play/], ['!playlist create Nope', /permission to create/], ['!playlist delete Tonight', /permission to remove/]] as const) {
    const n = from();
    d.say(text, IDS.other);
    await until(text, () => d.sent.slice(n).find((m) => re.test(text0(m))), 60000);
  }
  await cmd('!playlist play Tonight', /added to the queue/);
  assert.ok(!b.store.byName('Nope'));
  assert.ok(snap().people.some((p) => p.id === IDS.other));
  await b.call('prefs.set', { access: { play: { who: 'everyone', ids: [] }, edit: { who: 'everyone', ids: [] }, remove: { who: 'owner', ids: [] } } });
});
test('Spanish replies and !stats', async () => {
  await b.call('prefs.set', { language: 'es' });
  await cmd('!queue', /En cola/);
  await cmd('!volume 999', /El volumen va de 0 a 100/);
  await cmd('!stats', /horas de música/);
  const s = await b.call('stats', {}) as any;
  assert.ok(s.today.down > 1e6 && s.songs.length > 0 && s.songsOnDisk.songs > 0, JSON.stringify(s.today));
  await b.call('prefs.set', { language: 'en' });
});
test('the queue survives a restart of the bot', async () => {
  const before = [player()!.current!.url, ...player()!.queue.map((t) => t.url)];
  b.flush(); await b.bot.stop(); b.flush();
  const again = new Backend(yt, dir, { client: d.options, connectVoice: async () => null });
  void again.call('bot.start', { token: GOOD_TOKEN });
  await until('queue back', () => again.bot.snapshot().players[0]?.current, 30000);
  const p = again.bot.snapshot().players[0]!;
  assert.deepEqual([p.current!.url, ...p.queue.map((t) => t.url)], before);
  await again.bot.stop();
});
test('the Opus packets sent to Discord contain real sound', async () => {
  const OpusScript = createRequire(import.meta.url)('opusscript');
  const dec = new OpusScript(48000, 2);
  const s = yt.stream('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  const res = createAudioResource(s.pcm, { inputType: StreamType.Raw, inlineVolume: true });
  let n = 0, sum = 0, samples = 0;
  for await (const pkt of res.playStream) {
    const pcm = Buffer.from(dec.decode(pkt));
    for (let i = 0; i + 1 < pcm.length; i += 2) { sum += pcm.readInt16LE(i) ** 2; samples++; }
    if (++n >= 500) break;
  }
  s.kill();
  const rms = Math.sqrt(sum / samples);
  console.log(`500 packets, ${samples / 96000}s, rms ${rms.toFixed(0)}`);
  assert.equal(samples, 500 * 1920);
  assert.ok(rms > 300);
});
