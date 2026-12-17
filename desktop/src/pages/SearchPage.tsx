import { ListPlus, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Ctx } from '../App';
import { describeAdd, isLink, rpc, type AddResult, type Playlist, type Track } from '../api';
import { plural, t } from '../i18n';
import { Modal, NameDialog, Row } from '../ui';

/** Chooses a playlist, or creates one on the spot. */
export function PickPlaylist({ ctx, onPick, onClose }: { ctx: Ctx; onPick: (p: Playlist) => void; onClose: () => void }) {
  const [creating, setCreating] = useState(false);
  if (creating) return <NameDialog title={t('New playlist')} action={t('Create')} onClose={onClose} onSubmit={async (name) => { const p = await ctx.run(rpc<Playlist>('playlist.create', { name })); if (p) onPick(p); return !!p; }} />;
  return (
    <Modal title={t('Add to playlist')} onClose={onClose}>
      <div className="pick">{ctx.playlists.map((p) => <button key={p.id} onClick={() => { onPick(p); onClose(); }}><b>{p.name}</b><small>{plural(p.tracks.length)}</small></button>)}</div>
      <div className="btns"><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" onClick={() => setCreating(true)}>{t('New playlist')}</button></div>
    </Modal>
  );
}

export function SearchPage({ ctx, query }: { ctx: Ctx; query: string }) {
  const { run, channelId } = ctx;
  const link = isLink(query);
  const [results, setResults] = useState<Track[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<Track | 'link' | null>(null);
  useEffect(() => {
    if (link) return;
    let live = true;
    rpc<Track[]>('search', { query }).then((r) => live && setResults(r), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [query, link]);

  const addTo = async (p: Playlist) => {
    setBusy(true);
    await run(pick === 'link' ? rpc<AddResult>('playlist.addUrl', { id: p.id, url: query }) : rpc<AddResult>('playlist.addTrack', { id: p.id, track: pick }), (r) => describeAdd(r, p.name));
    setBusy(false);
  };
  const playLink = async () => {
    setBusy(true);
    await run(rpc<{ added: number; skipped: number; note: string | null }>('play.url', { url: query, channelId }), (r) => `${t('{0} added to the queue.', plural(r.added))} ${r.note ?? ''}`);
    setBusy(false);
  };

  return (
    <>
      <h1>{link ? t('Open link') : t('Search')}</h1>
      {link ? (
        <section className="card"><p className="url">{query}</p>
          <div className="btns left"><button className="btn primary" disabled={busy} onClick={() => void playLink()}><Play /> {busy ? t('Loading…') : t('Play')}</button><button className="btn" disabled={busy} onClick={() => setPick('link')}><ListPlus /> {t('Add to playlist')}</button></div>
        </section>
      ) : error ? <div className="notice">{error}</div> : !results ? <p className="empty">{t('Searching YouTube for “{0}”…', query)}</p> : !results.length ? <p className="empty">{t('No results for “{0}”.', query)}</p> : (
        <ul className="list">{results.map((x) => (
          <Row key={x.url} track={x}>
            <button className="icon" title={t('Play')} onClick={() => void run(rpc('play.track', { track: x, channelId }), t('Added to the queue.'))}><Play /></button>
            <button className="icon" title={t('Add to playlist')} onClick={() => setPick(x)}><ListPlus /></button>
          </Row>))}</ul>
      )}
      {pick && <PickPlaylist ctx={ctx} onPick={(p) => void addTo(p)} onClose={() => setPick(null)} />}
    </>
  );
}
