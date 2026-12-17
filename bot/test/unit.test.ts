import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { splitArgs, splitNameAndRest } from '../src/bot.ts';
import { addSecret, redact } from '../src/log.ts';
import { ranked } from '../src/resolver.ts';
import { PlaylistStore } from '../src/store.ts';
import { UserError, type Track } from '../src/types.ts';
import { parseUrl } from '../src/urls.ts';
import { fmt } from '../src/views.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dm-'));
const t = (title: string, id = title.padEnd(11, 'x').slice(0, 11), durationMs = 200000): Track => ({ title, artist: 'A', url: `https://www.youtube.com/watch?v=${id}`, provider: 'youtube', durationMs, thumbnail: null });

test('urls: accepted forms are canonicalised', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?si=abc', '<https://m.youtube.com/watch?v=dQw4w9WgXcQ>', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDabc'])
    assert.equal(parseUrl(u).url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(parseUrl('https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI').type, 'yt-playlist');
  assert.equal(parseUrl('https://open.spotify.com/intl-es/track/4cOdK2wGLETKBW3PvgPWqT?si=1').type, 'sp-track');
  assert.equal(parseUrl('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M').type, 'sp-playlist');
});
test('urls: everything else is refused', () => {
  for (const u of ['file:///C:/Windows/win.ini', 'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', 'http://127.0.0.1/x', 'https://www.youtube.com/watch?v=--exec=calc', 'https://open.spotify.com/artist/4cOdK2wGLETKBW3PvgPWqT', 'nope', 'https://www.youtube.com/'])
    assert.throws(() => parseUrl(u), UserError);
});
test('store: full lifecycle survives a reload', () => {
  const dir = tmp();
  const s = new PlaylistStore(dir);
  s.create('Road Trip'); s.create('Chill');
  assert.throws(() => s.create('road trip'), /already exists/);
  assert.throws(() => s.create('   '), /needs a name/);
  assert.deepEqual([s.add('road trip', [t('one'), t('two'), t('one')])].map((r) => [r.added, r.duplicates]), [[2, 1]]);
  assert.equal(s.add('Road Trip', [t('one')]).duplicates, 1);
  s.rename('Chill', 'Calm');
  assert.throws(() => s.rename('Calm', 'ROAD TRIP'), /already exists/);
  const again = new PlaylistStore(dir);
  assert.deepEqual(again.all().map((p) => [p.name, p.tracks.length]), [['Calm', 0], ['Road Trip', 2]]);
  again.delete('Calm');
  assert.equal(new PlaylistStore(dir).all().length, 1);
  assert.throws(() => again.get('Calm'), /no playlist/);
});
test('store: remove by number, title and ambiguity', () => {
  const s = new PlaylistStore(tmp());
  s.create('P'); s.add('P', [t('Blue Moon'), t('Blue Sky'), t('Red')]);
  assert.throws(() => s.removeSong('P', 'blue'), /2 tracks match/);
  assert.equal(s.removeSong('P', '2').title, 'Blue Sky');
  assert.equal(s.removeSong('P', 'blue').title, 'Blue Moon');
  assert.throws(() => s.removeSong('P', 'zzz'), /No track/);
});
test('store: a damaged file falls back to the backup and is never destroyed', () => {
  const dir = tmp();
  const s = new PlaylistStore(dir);
  s.create('A'); s.create('B');
  fs.writeFileSync(path.join(dir, 'playlists.json'), '{broken');
  assert.deepEqual(new PlaylistStore(dir).all().map((p) => p.name), ['A']);
  fs.writeFileSync(path.join(dir, 'playlists.json.bak'), '{broken');
  assert.equal(new PlaylistStore(dir).all().length, 0);
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.damaged-')));
});
test('argument parsing handles names with spaces', () => {
  assert.deepEqual(splitArgs('"Road Trip" https://x'), ['Road Trip', 'https://x']);
  assert.deepEqual(splitNameAndRest('"Road Trip" Blue Moon', []), ['Road Trip', 'Blue Moon']);
  assert.deepEqual(splitNameAndRest('road trip blue moon', ['Road', 'Road Trip']), ['road trip', 'blue moon']);
  assert.deepEqual(splitNameAndRest('Chill 3', ['Chill']), ['Chill', '3']);
});
test('spotify matching prefers the right length and avoids covers', () => {
  const want = { ...t('Runaway'), provider: 'spotify' as const, durationMs: 250000 };
  const pick = ranked(want, [t('Runaway (Live)', 'aaaaaaaaaaa', 300000), t('Runaway karaoke', 'bbbbbbbbbbb', 250000), t('AURORA - Runaway', 'ccccccccccc', 251000)]);
  assert.equal(pick[0]!.track.title, 'AURORA - Runaway');
});
test('logs never contain secrets', () => {
  addSecret('super-secret-value');
  assert.equal(redact('x super-secret-value y'), 'x [redacted] y');
  assert.ok(!redact(`tok ${'M'.repeat(24)}.${'a'.repeat(6)}.${'b'.repeat(38)}`).includes('bbbb'));
});
test('durations', () => { assert.equal(fmt(65000), '1:05'); assert.equal(fmt(3723000), '1:02:03'); assert.equal(fmt(null), 'live'); });

test('every translatable text has a Spanish version with the same placeholders', async () => {
  const { ES } = await import('../src/es.ts');
  const missing = new Set<string>();
  const src = path.resolve(import.meta.dirname, '../src');
  for (const f of fs.readdirSync(src)) for (const m of fs.readFileSync(path.join(src, f), 'utf8').matchAll(/\btr\('((?:[^'\\]|\\.)*)'/g)) {
    const k = m[1]!.replace(/\\n/g, '\n').replace(/\\'/g, "'");
    if (!ES[k] && k !== 'Playlists') missing.add(k);
  }
  const { HELP } = await import('../src/views.ts');
  for (const [, d] of HELP) if (!ES[d]) missing.add(d);
  assert.deepEqual([...missing], []);
});
test('playlist permissions', async () => {
  const { allowed, parseAccess } = await import('../src/access.ts');
  const me = { id: '400000000000000001', roles: ['500000000000000001'], admin: false };
  assert.ok(allowed({ who: 'everyone', ids: [] }, me));
  assert.ok(!allowed({ who: 'admins', ids: [] }, me));
  assert.ok(allowed({ who: 'admins', ids: [] }, { ...me, admin: true }));
  assert.ok(allowed({ who: 'owner', ids: [] }, me, me.id) && !allowed({ who: 'owner', ids: [] }, me, 'x') && !allowed({ who: 'owner', ids: [] }, me));
  assert.ok(allowed({ who: 'chosen', ids: [me.id] }, me) && allowed({ who: 'chosen', ids: me.roles }, me) && !allowed({ who: 'chosen', ids: [] }, me));
  assert.equal(parseAccess({ play: { who: 'hacker', ids: ['x'] } }).play.who, 'everyone');
});
test('song cache: removes the least recently played first', async () => {
  const { AudioCache } = await import('../src/cache.ts');
  const dir = tmp(); const c = new AudioCache(dir); c.configure(true, 100);
  const put = async (id: string, mb: number, age: number) => { const w = c.writer(id); w.stream.write(Buffer.alloc(mb * 1048576)); w.done(true); await new Promise((r) => setTimeout(r, 150)); const t = new Date(Date.now() - age * 1000); if (c.has(id)) fs.utimesSync(path.join(dir, 'songs', `${id}.audio`), t, t); };
  await put('aaaaaaaaaaa', 40, 300); await put('bbbbbbbbbbb', 40, 200); c.take('aaaaaaaaaaa'); await put('ccccccccccc', 40, 0);
  assert.deepEqual([c.has('aaaaaaaaaaa'), c.has('bbbbbbbbbbb'), c.has('ccccccccccc')], [true, false, true]);
  c.clear(); assert.equal(c.info().usedBytes, 0);
});
