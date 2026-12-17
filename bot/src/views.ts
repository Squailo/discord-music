// Everything the bot shows in Discord: embeds, buttons and menus. No state lives here.
import { plural, tr } from './i18n.ts';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, escapeMarkdown } from 'discord.js';
import type { GuildPlayer } from './player.ts';
import type { Stats } from './stats.ts';
import type { Playlist, Track } from './types.ts';

const GREEN = 0x65cb88;
const RED = 0xe5534b;
const PAGE = 10;

export const fmt = (ms: number | null) => {
  if (ms == null) return 'live';
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60);
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
};
export const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const safe = (s: string, n = 80) => escapeMarkdown(cut(s.replace(/[[\]]/g, ''), n));
export const link = (t: Track, n = 70) => `[${safe(t.title, n)}](${t.url})`;

export const embed = (title: string, text?: string) => {
  const e = new EmbedBuilder().setColor(GREEN).setTitle(cut(title, 250));
  return text ? e.setDescription(cut(text, 4000)) : e;
};
export const failEmbed = (text: string) => new EmbedBuilder().setColor(RED).setDescription(cut(text, 1000));

const button = (id: string, label: string, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
const buttons = (...b: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(b);

/** The trailing word keeps both ids unique. */
const pager = (id: string, n: number, pages: number) => buttons(
  button(`${id}:${n - 1}:prev`, tr('Previous'), ButtonStyle.Secondary, n <= 0),
  button(`${id}:${n + 1}:next`, tr('Next'), ButtonStyle.Secondary, n >= pages - 1));

const paginate = <T>(items: T[], page: number) => {
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  const n = Math.min(Math.max(0, page || 0), pages - 1);
  return { n, pages, slice: items.slice(n * PAGE, (n + 1) * PAGE) };
};
const numbered = (tracks: Track[], n: number) => tracks.map((t, i) => `\`${n * PAGE + i + 1}.\` ${link(t, 60)} · ${fmt(t.durationMs)}`).join('\n');
const totalMs = (tracks: Track[]) => tracks.reduce((s, t) => s + (t.durationMs ?? 0), 0);

export const HELP: [string, string][] = [
  ['!play NAME or LINK', 'Search, or play a YouTube / Spotify track or playlist'],
  ['!search NAME', 'Search YouTube and pick a result'],
  ['!pause · !resume · !skip · !stop', 'Playback controls'],
  ['!queue · !nowplaying · !shuffle', 'See or shuffle the queue'],
  ['!repeat off / song / queue', 'Repeat mode'],
  ['!playnext NAME or LINK', 'Like !play, but it plays right after this song'],
  ['!remove 3 · !move 5 1', 'Remove a song from the queue, or move it'],
  ['!volume 0-100', 'Change the volume'],
  ['!stats', 'What this server listens to'],
  ['!join · !leave', 'Join or leave your voice channel'],
  ['!playlists', 'Show saved playlists'],
  ['!playlist create / delete / show / play NAME', 'Manage a playlist'],
  ['!playlist add NAME LINK', 'Save a track or a whole playlist'],
  ['!playlist remove NAME SONG', 'SONG is its number or title'],
  ['!playlist save NAME', 'Save what is playing and queued as a playlist'],
];

export function playerPanel(p: GuildPlayer | undefined) {
  const t = p?.current;
  if (p?.waitingUntil) return { embeds: [blockedEmbed(p.waitingUntil, p.queue.length)], components: [] };
  if (!p || !t) return { embeds: [embed(tr('Nothing is playing'), tr('Use `!play NAME` to start.'))], components: [] };
  const done = t.durationMs ? Math.min(19, Math.floor((p.positionMs / t.durationMs) * 20)) : 0;
  const e = embed(p.loading ? tr('Loading') : p.paused ? tr('Paused') : tr('Now playing'),
    `**${link(t, 100)}**\n${safe(t.artist)}\n\n\`${fmt(p.positionMs)}\` ${'▬'.repeat(done)}●${'▬'.repeat(19 - done)} \`${fmt(t.durationMs)}\``)
    .setFooter({ text: tr('Requested by {0} · Volume {1}% · Repeat {2} · {3} in queue', cut(t.requestedBy, 60), p.volume, tr(p.repeat), p.queue.length) });
  if (t.thumbnail) e.setThumbnail(t.thumbnail);
  return {
    embeds: [e],
    components: [buttons(
      button('np:pause', p.paused ? tr('Resume') : tr('Pause'), ButtonStyle.Success), button('np:skip', tr('Skip')), button('np:shuffle', tr('Shuffle')),
      button('np:repeat', tr('Repeat: {0}', tr(p.repeat))), button('np:stop', tr('Stop'), ButtonStyle.Danger))],
  };
}

export function queueView(p: GuildPlayer | undefined, page: number) {
  if (!p?.current && !p?.queue.length) return { embeds: [embed(tr('Queue'), tr('The queue is empty. Use `!play NAME` to add something.'))], components: [] };
  const { n, pages, slice } = paginate(p.queue, page);
  const e = embed(tr('Queue'), tr('**Now:** {0}\n\n{1}', p.current ? link(p.current, 60) : tr('waiting for YouTube'), numbered(slice, n) || tr('Nothing else is queued.')))
    .setFooter({ text: tr('In queue: {0} · {1} · Repeat {2} · Page {3}/{4}', plural(p.queue.length), fmt(totalMs(p.queue)), tr(p.repeat), n + 1, pages) });
  return { embeds: [e], components: pages > 1 ? [pager('q', n, pages)] : [] };
}

export function playlistsView(all: Playlist[], page = 0) {
  if (!all.length) return { embeds: [embed(tr('Playlists'), tr('No playlists yet. Create one with `!playlist create NAME`.'))], components: [] };
  const { n, pages, slice } = paginate(all, page);
  const e = embed(tr('Playlists'), slice.map((p) => `**${escapeMarkdown(p.name)}**\n${plural(p.tracks.length)} · ${fmt(totalMs(p.tracks))}`).join('\n\n'))
    .setFooter({ text: `${plural(all.length, 'playlist')} · ${tr('Page {0}/{1}', n + 1, pages)}` });
  const cover = slice.map((p) => p.tracks[0]?.thumbnail).find(Boolean);
  if (cover) e.setThumbnail(cover);
  const menu = new StringSelectMenuBuilder().setCustomId('pl:open').setPlaceholder('Open a playlist')
    .addOptions(slice.map((p) => ({ label: cut(p.name, 100), description: plural(p.tracks.length), value: p.id })));
  return { embeds: [e], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu), ...(pages > 1 ? [pager('pls', n, pages)] : [])] };
}

export function playlistView(p: Playlist, page = 0) {
  const { n, pages, slice } = paginate(p.tracks, page);
  const e = embed(p.name, numbered(slice, n) || tr('This playlist is empty. Add something with `!playlist add NAME LINK`.'))
    .setFooter({ text: `${plural(p.tracks.length)} · ${tr('Page {0}/{1}', n + 1, pages)}` });
  if (p.tracks[0]?.thumbnail) e.setThumbnail(p.tracks[0].thumbnail);
  const row = buttons(button(`pl:play:${p.id}`, tr('Play'), ButtonStyle.Success, !p.tracks.length), button('pls:0', tr('All playlists')));
  return { embeds: [e], components: pages > 1 ? [row, pager(`pl:page:${p.id}`, n, pages)] : [row] };
}

export function deleteView(p: Playlist, userId: string) {
  return {
    embeds: [embed(tr('Delete "{0}"?', p.name), tr('It has {0}. This cannot be undone.', plural(p.tracks.length)))],
    components: [buttons(button(`pl:del:${p.id}:${userId}`, tr('Delete'), ButtonStyle.Danger), button(`pl:keep:${p.id}:${userId}`, tr('Keep it')))],
  };
}

export function searchView(id: string, tracks: Track[], query: string) {
  const menu = new StringSelectMenuBuilder().setCustomId(`s:${id}`).setPlaceholder('Choose a song to play')
    .addOptions(tracks.map((t, i) => ({ label: cut(`${i + 1}. ${t.title}`, 100), description: cut(`${t.artist || 'YouTube'} · ${fmt(t.durationMs)}`, 100), value: String(i) })));
  const e = embed(tr('Results for "{0}"', cut(query, 80)), tracks.map((t, i) => `\`${i + 1}.\` ${link(t, 60)}\n${safe(t.artist, 40)} · ${fmt(t.durationMs)}`).join('\n'))
    .setFooter({ text: tr('Choose a result within 2 minutes, or cancel') });
  return { embeds: [e], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu), buttons(button(`cancel:${id}`, tr('Cancel')))] };
}

export function blockedEmbed(until: number, queued: number) {
  return failEmbed(tr('YouTube is blocking requests for now. I will try again <t:{0}:R>. The queue is safe ({1}), and saved songs still play.', Math.ceil(until / 1000), plural(queued)));
}

export function statsView(s: ReturnType<Stats['summary']>) {
  if (!s.songs.length) return { embeds: [embed(tr('Statistics'), tr('Nothing has been played yet.'))] };
  const medal = (i: number) => ['🥇', '🥈', '🥉'][i] ?? `\`${i + 1}.\``;
  const lines = (l: { name: string; plays: number; url?: string }[], links = false) => l.slice(0, 5).map((c, i) => `${medal(i)} ${links && c.url ? `[${safe(c.name, 50)}](${c.url})` : safe(c.name, 40)} · ${plural(c.plays, 'play')}`).join('\n');
  const hours = s.total.ms / 3600_000;
  const e = embed(tr('Statistics'), tr('{0} hours of music · {1} played', hours < 10 ? hours.toFixed(1) : Math.round(hours), plural(s.total.plays)))
    .addFields({ name: tr('Top songs'), value: lines(s.songs, true) }, { name: tr('Top artists'), value: lines(s.artists) || '-', inline: true }, { name: tr('Most requests'), value: lines(s.people) || '-', inline: true });
  if (s.songs[0]?.thumbnail) e.setThumbnail(s.songs[0].thumbnail);
  return { embeds: [e] };
}

export function loadedEmbed(kind: 'track' | 'playlist', title: string | null, tracks: Track[], added: number, skipped: number, note?: string) {
  const t = tracks[0]!;
  const lines = kind === 'track'
    ? [`**${link(t, 100)}**`, `${safe(t.artist, 60)} · ${fmt(t.durationMs)}`]
    : [`**${safe(title ?? 'Playlist', 100)}**`, tr('{0} loaded into the queue.', plural(added))];
  if (added < tracks.length) lines.push(tr('{0} did not fit in the queue.', plural(tracks.length - added)));
  if (skipped) lines.push(tr('Skipped: {0}.', plural(skipped, 'unavailable track')));
  if (note) lines.push('', note);
  const e = embed(kind === 'track' ? tr('Added to the queue') : tr('Playlist loaded'), lines.join('\n'));
  return t.thumbnail ? e.setThumbnail(t.thumbnail) : e;
}
