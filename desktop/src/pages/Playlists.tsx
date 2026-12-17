import { ArrowLeft, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Ctx } from '../App';
import { describeAdd, fmt, rpc, type AddResult, type Playlist } from '../api';
import { plural, t } from '../i18n';
import { Art, Confirm, NameDialog, Row } from '../ui';

const total = (p: Playlist) => fmt(p.tracks.reduce((s, x) => s + (x.durationMs ?? 0), 0));

export function Playlists({ ctx }: { ctx: Ctx }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const open = ctx.playlists.find((p) => p.id === openId);
  const play = (p: Playlist, trackId?: string) => void ctx.run(rpc<number>('play.playlist', { id: p.id, trackId, channelId: ctx.channelId }), (n) => t('{0} added to the queue.', plural(n)));
  if (open) return <Detail key={open.id} ctx={ctx} p={open} play={play} back={() => setOpenId(null)} />;
  return (
    <>
      <h1>{t('Playlists')} <button className="icon plus" title={t('New playlist')} onClick={() => setCreating(true)}><Plus /></button></h1>
      {!ctx.playlists.length && <p className="empty">{t('No playlists yet.')} <button className="link" onClick={() => setCreating(true)}>{t('Create your first one')}</button></p>}
      <div className="grid">{ctx.playlists.map((p) => (
        <div className="tile" key={p.id}>
          <button className="open" onClick={() => setOpenId(p.id)}>
            <Art src={p.tracks.find((x) => x.thumbnail)?.thumbnail} />
            <span className="t">{p.name}</span><span className="sub">{plural(p.tracks.length)} · {total(p)}</span>
          </button>
          <button className="fab" title={t('Play {0}', p.name)} disabled={!p.tracks.length} onClick={() => play(p)}><Play /></button>
        </div>))}</div>
      {creating && <NameDialog title={t('New playlist')} action={t('Create')} onClose={() => setCreating(false)} onSubmit={async (name) => { const p = await ctx.run(rpc<Playlist>('playlist.create', { name })); if (p) setOpenId(p.id); return !!p; }} />}
    </>
  );
}

function Detail({ ctx, p, play, back }: { ctx: Ctx; p: Playlist; play: (p: Playlist, trackId?: string) => void; back: () => void }) {
  const { run } = ctx;
  const [filter, setFilter] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return p.tracks.map((x, i) => ({ x, n: i + 1 })).filter(({ x }) => !f || `${x.title} ${x.artist}`.toLowerCase().includes(f));
  }, [p.tracks, filter]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await run(rpc<AddResult>('playlist.addUrl', { id: p.id, url }), (r) => describeAdd(r, p.name))) setUrl('');
    setBusy(false);
  };
  return (
    <>
      <button className="link back" onClick={back}><ArrowLeft /> {t('All playlists')}</button>
      <section className="stage">
        <Art src={p.tracks.find((x) => x.thumbnail)?.thumbnail} className="cover" />
        <div className="grow"><h1>{p.name}</h1><p className="sub">{plural(p.tracks.length)} · {total(p)}</p>
          <div className="btns left">
            <button className="btn primary" disabled={!p.tracks.length} onClick={() => play(p)}><Play /> {t('Play')}</button>
            <button className="btn" onClick={() => setDialog('rename')}><Pencil /> {t('Rename')}</button>
            <button className="btn" onClick={() => setDialog('delete')}><Trash2 /> {t('Delete')}</button>
          </div></div>
      </section>
      <div className="tools">
        <form onSubmit={(e) => void add(e)}><input aria-label={t('Link to add')} placeholder={t('Paste a YouTube or Spotify link')} value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} /><button className="btn" disabled={busy || !url.trim()}>{busy ? t('Adding…') : t('Add')}</button></form>
        <input aria-label={t('Search in this playlist')} placeholder={t('Search in this playlist')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {!p.tracks.length ? <p className="empty">{t('This playlist is empty. Paste a link above, or use the search at the top.')}</p> : !shown.length ? <p className="empty">{t('No track matches “{0}”.', filter)}</p> : (
        <ul className="list">{shown.map(({ x, n }) => (
          <Row key={x.id} index={n} track={x}>
            <button className="icon" title={t('Play from here')} onClick={() => play(p, x.id)}><Play /></button>
            <button className="icon" title={t('Remove from playlist')} onClick={() => void run(rpc('playlist.removeTrack', { id: p.id, trackId: x.id }), t('Removed “{0}”.', x.title))}><X /></button>
          </Row>))}</ul>)}
      {dialog === 'rename' && <NameDialog title={t('Rename playlist')} action={t('Rename')} initial={p.name} onClose={() => setDialog(null)} onSubmit={async (name) => !!(await run(rpc<Playlist>('playlist.rename', { id: p.id, name })))} />}
      {dialog === 'delete' && <Confirm title={t('Delete “{0}”?', p.name)} text={t('It has {0}. This cannot be undone.', plural(p.tracks.length))} action={t('Delete')} danger onClose={() => setDialog(null)} onYes={() => { back(); void run(rpc('playlist.delete', { id: p.id }), t('Playlist deleted.')); }} />}
    </>
  );
}
