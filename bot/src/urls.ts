import { tr } from './i18n.ts';
import { UserError } from './types.ts';

export type ParsedUrl =
  | { type: 'yt-video'; url: string; alsoPlaylist: boolean }
  | { type: 'yt-playlist'; url: string }
  | { type: 'sp-track' | 'sp-playlist' | 'sp-album'; id: string; url: string };

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const VIDEO_ID = /^[\w-]{11}$/;
const LIST_ID = /^[\w-]{10,100}$/;

export const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const looksLikeUrl = (s: string) => /^(https?:\/\/|www\.|spotify:)/i.test(s.trim());

/**
 * Accepts only known hosts and rebuilds the URL from validated ids, so nothing
 * a Discord user types is ever handed to yt-dlp or fetch verbatim.
 */
export function parseUrl(raw: string): ParsedUrl {
  let text = raw.trim().replace(/^<(.*)>$/, '$1');
  const uri = /^spotify:(track|playlist|album):(\w+)$/.exec(text);
  if (uri) text = `https://open.spotify.com/${uri[1]}/${uri[2]}`;
  if (/^www\./i.test(text)) text = `https://${text}`;
  let u: URL;
  try { u = new URL(text); } catch { throw new UserError(tr('That is not a valid URL.')); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UserError(tr('Only http(s) links are supported.'));
  const host = u.hostname.toLowerCase();

  if (host === 'youtu.be' || YT_HOSTS.has(host)) {
    const path = u.pathname.split('/').filter(Boolean);
    const id = host === 'youtu.be' ? path[0]
      : ['shorts', 'live', 'embed', 'v'].includes(path[0] ?? '') ? path[1]
      : u.searchParams.get('v');
    const list = u.searchParams.get('list');
    if (id && VIDEO_ID.test(id)) return { type: 'yt-video', url: videoUrl(id), alsoPlaylist: !!list };
    if (list && LIST_ID.test(list)) return { type: 'yt-playlist', url: `https://www.youtube.com/playlist?list=${list}` };
    throw new UserError(tr('That YouTube link is not a video or a playlist.'));
  }
  if (host === 'open.spotify.com') {
    const m = /^\/(?:intl-[\w-]+\/)?(track|playlist|album)\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname);
    if (!m) throw new UserError(tr('Only Spotify track, album and playlist links are supported.'));
    return { type: `sp-${m[1]}` as 'sp-track', id: m[2]!, url: `https://open.spotify.com/${m[1]}/${m[2]}` };
  }
  throw new UserError(tr('Unsupported link. Use a YouTube or Spotify URL.'));
}
