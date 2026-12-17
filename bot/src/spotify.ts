import { tr } from './i18n.ts';
import { log } from './log.ts';
import { UserError, errorText, type Resolved, type Track } from './types.ts';

type Kind = 'track' | 'playlist' | 'album';
const trackUrl = (id: string) => `https://open.spotify.com/track/${id}`;

/**
 * Spotify provides metadata only; audio is matched on YouTube at play time.
 * Uses the official Web API when credentials are configured and falls back to the
 * public embed page, which needs no login but lists at most about 100 tracks.
 */
export class Spotify {
  private id = '';
  private secret = '';
  private token: { value: string; expires: number } | null = null;

  configure(id?: string | null, secret?: string | null) {
    this.id = id?.trim() ?? '';
    this.secret = secret?.trim() ?? '';
    this.token = null;
  }

  async resolve(kind: Kind, id: string): Promise<Resolved> {
    if (this.id && this.secret) {
      try { return await this.viaApi(kind, id); }
      catch (e) { log.warn(`Spotify API could not load this ${kind} (${errorText(e)}); using the public page instead`); }
    }
    return this.viaEmbed(kind, id);
  }

  private async api(path: string): Promise<any> {
    if (!this.token || this.token.expires < Date.now()) {
      const r = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Basic ${Buffer.from(`${this.id}:${this.secret}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'client_credentials' }),
      });
      if (!r.ok) throw new Error(r.status === 400 || r.status === 401 ? 'credentials rejected' : `HTTP ${r.status}`);
      const j = await r.json() as { access_token: string; expires_in: number };
      this.token = { value: j.access_token, expires: Date.now() + (j.expires_in - 60) * 1000 };
    }
    const r = await fetch(`https://api.spotify.com/v1/${path}`, { headers: { Authorization: `Bearer ${this.token.value}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  async testCredentials(): Promise<void> {
    this.token = null;
    try { await this.api('tracks/4cOdK2wGLETKBW3PvgPWqT'); }
    catch (e) { throw new UserError(tr('Spotify check failed: {0}', errorText(e))); }
  }

  private async viaApi(kind: Kind, id: string): Promise<Resolved> {
    const map = (t: any, cover?: string): Track => ({
      title: t.name, artist: (t.artists ?? []).map((a: any) => a.name).join(', '), url: trackUrl(t.id), provider: 'spotify',
      durationMs: t.duration_ms ?? null, thumbnail: t.album?.images?.[0]?.url ?? cover ?? null,
    });
    if (kind === 'track') {
      const t = map(await this.api(`tracks/${id}`));
      return { kind: 'track', title: t.title, tracks: [t], skipped: 0 };
    }
    const head = await this.api(`${kind}s/${id}`);
    const tracks: Track[] = [];
    let total = 0;
    for (let offset = 0; ; offset += 50) {
      const page = await this.api(`${kind}s/${id}/${kind === 'playlist' ? 'items' : 'tracks'}?limit=50&offset=${offset}`);
      total = page.total;
      for (const it of page.items) {
        const t = kind === 'playlist' ? it?.item ?? it?.track : it;
        if (t?.id && (!t.type || t.type === 'track')) tracks.push(map(t, head.images?.[0]?.url));
      }
      if (!page.next) break;
    }
    if (!tracks.length) throw new Error('no tracks returned');
    return { kind: 'playlist', title: head.name, tracks, skipped: total - tracks.length };
  }

  private async viaEmbed(kind: Kind, id: string): Promise<Resolved> {
    let entity: any;
    try {
      const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(15_000) });
      const m = /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(await r.text());
      entity = m && JSON.parse(m[1]!)?.props?.pageProps?.state?.data?.entity;
    } catch (e) { throw new UserError(tr('Could not reach Spotify: {0}', errorText(e))); }
    if (!entity) throw new UserError(tr('Spotify did not return that {0}. It may be private or deleted.', kind));
    const images: { url: string; maxWidth?: number }[] = entity.visualIdentity?.image ?? [];
    const cover = images.find((i) => i.maxWidth === 300)?.url ?? images[0]?.url ?? entity.coverArt?.sources?.[0]?.url ?? null;

    if (kind === 'track') {
      const t: Track = { title: entity.name, artist: (entity.artists ?? []).map((a: any) => a.name).join(', '), url: trackUrl(id), provider: 'spotify', durationMs: entity.duration ?? null, thumbnail: cover };
      return { kind: 'track', title: t.title, tracks: [t], skipped: 0 };
    }
    const tracks: Track[] = (entity.trackList ?? [])
      .filter((t: any) => /^spotify:track:\w{22}$/.test(t.uri ?? '') && t.title)
      .map((t: any) => ({ title: t.title, artist: String(t.subtitle ?? '').replaceAll('\u00a0', ' '), url: trackUrl(t.uri.split(':')[2]), provider: 'spotify', durationMs: t.duration ?? null, thumbnail: cover }));
    if (!tracks.length) throw new UserError(tr('That Spotify {0} is empty or private.', kind));
    const capped = tracks.length >= 50 && tracks.length % 50 === 0;
    return { kind: 'playlist', title: entity.name ?? entity.title ?? null, tracks, skipped: 0,
      note: capped ? tr('Spotify only lists the first {0} tracks publicly; anything longer is cut off there.', tracks.length) : undefined };
  }
}
