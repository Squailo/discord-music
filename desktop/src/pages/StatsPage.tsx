import { useEffect, useState } from 'react';
import type { Ctx } from '../App';
import { rpc, size, type Counted, type ServerStats } from '../api';
import { plural, t } from '../i18n';
import { history, type Sample } from '../usage';
import { Art, Confirm } from '../ui';

const SPAN = 10 * 60_000;

/** One measure over the last ten minutes. Hover to read a moment. */
function Chart({ title, samples, value, format }: { title: string; samples: Sample[]; value: (s: Sample) => number; format: (n: number) => string }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 400, H = 84, now = Date.now();
  const pts = samples.filter((s) => now - s.at <= SPAN);
  const peak = Math.max(...pts.map(value), 0);
  const max = peak * 1.15 || 1;
  const x = (s: Sample) => W - ((now - s.at) / SPAN) * W;
  const y = (s: Sample) => H - (value(s) / max) * H;
  const line = pts.map((s, i) => `${i ? 'L' : 'M'}${x(s).toFixed(1)},${y(s).toFixed(1)}`).join('');
  const shown = at == null ? pts.at(-1) : pts.reduce((a, b) => (Math.abs(x(b) - at) < Math.abs(x(a) - at) ? b : a), pts[0]!);
  return (
    <figure className="card chart">
      <figcaption><span>{title}</span><b>{shown ? format(value(shown)) : '…'}</b><small>{at != null && shown ? new Date(shown.at).toLocaleTimeString() : t('peak {0}', format(peak))}</small></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${title}: ${shown ? format(value(shown)) : ''}`}
        onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (pts.length) setAt(((e.clientX - r.left) / r.width) * W); }} onMouseLeave={() => setAt(null)}>
        {pts.length > 1 && <><path className="area" d={`${line}L${x(pts.at(-1)!)},${H}L${x(pts[0]!)},${H}Z`} /><path className="line" d={line} /></>}
        {at != null && shown && <line className="cursor" x1={x(shown)} x2={x(shown)} y1={0} y2={H} />}
      </svg>
    </figure>
  );
}

function Top({ title, items, art }: { title: string; items: Counted[]; art?: boolean }) {
  const max = items[0]?.plays ?? 1;
  return (
    <section className="card"><h3>{title}</h3>
      {!items.length ? <p className="empty">{t('Nothing yet.')}</p> : <ol className="top">{items.map((c) => (
        <li key={c.url ?? c.name}>{art && <Art src={c.thumbnail} />}<div className="grow"><div className="t">{c.name}</div><div className="meter"><i style={{ width: `${(c.plays / max) * 100}%` }} /></div></div><span className="dur">{plural(c.plays, 'play')}</span></li>))}</ol>}
    </section>
  );
}

const ago = (ms: number) => { const m = Math.floor(ms / 60000); const h = Math.floor(m / 60); return h >= 24 ? t('{0} d {1} h', Math.floor(h / 24), h % 24) : h ? t('{0} h {1} min', h, m % 60) : t('{0} min', m); };
const hours = (ms: number) => { const h = ms / 3600_000; return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`; };

export function StatsPage({ ctx }: { ctx: Ctx }) {
  const [s, setS] = useState<ServerStats | null>(null);
  const [samples, setSamples] = useState<Sample[]>(history());
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    const load = () => { setSamples(history()); rpc<ServerStats>('stats').then(setS, () => {}); };
    load();
    const i = setInterval(load, 2000);
    return () => clearInterval(i);
  }, []);
  const last = samples.at(-1);
  const total = s ? s.fromDisk + s.fromWeb : 0;
  const traffic = (label: string, d: { down: number; up: number; ms: number; plays: number }) => <tr><th>{label}</th><td>{size(d.down)}</td><td>{size(d.up)}</td><td>{hours(d.ms)}</td><td>{d.plays}</td></tr>;
  return (
    <>
      <h1>{t('Statistics')}</h1>
      <div className="charts">
        <Chart title={t('Memory')} samples={samples} value={(x) => x.bot + x.tools + x.window} format={size} />
        <Chart title={t('Processor')} samples={samples} value={(x) => x.cpu} format={(n) => `${n.toFixed(1)}%`} />
        <Chart title={t('Download')} samples={samples} value={(x) => x.down} format={(n) => `${size(n)}/s`} />
        <Chart title={t('Upload')} samples={samples} value={(x) => x.up} format={(n) => `${size(n)}/s`} />
      </div>
      <div className="stats">
        <div className="card"><small>{t('Bot memory')}</small><b>{last ? size(last.bot) : '…'}</b></div>
        <div className="card"><small>{t('Download tools')}</small><b>{last ? size(last.tools) : '…'}</b></div>
        <div className="card"><small>{t('This window')}</small><b>{last ? size(last.window) : '…'}</b><small>{t('0 when closed to the tray')}</small></div>
        <div className="card"><small>{t('Songs on disk')}</small><b>{s ? size(s.songsOnDisk.usedBytes) : '…'}</b><small>{s ? plural(s.songsOnDisk.songs, 'song') : ''}</small></div>
        <div className="card"><small>{t('Discord ping')}</small><b>{ctx.state.ping != null ? `${ctx.state.ping} ms` : '-'}</b></div>
        <div className="card"><small>{t('Running for')}</small><b>{s ? ago(Date.now() - s.startedAt) : '…'}</b></div>
        <div className="card"><small>{t('Played from disk')}</small><b>{total ? `${Math.round((s!.fromDisk / total) * 100)}%` : '-'}</b></div>
        <div className="card"><small>{t('Songs that failed')}</small><b>{s?.failed ?? '…'}</b></div>
      </div>
      {s && <section className="card"><h3>{t('Traffic and listening')}</h3>
        <table><thead><tr><th /><th>{t('Download')}</th><th>{t('Upload')}</th><th>{t('Music')}</th><th>{t('Songs')}</th></tr></thead><tbody>{traffic(t('Today'), s.today)}{traffic(t('This month'), s.month)}{traffic(t('Total'), s.total)}</tbody></table>
        <p className="sub">{t('Counts the audio. Searches and images add a little more.')}</p></section>}
      {s && <div className="two even"><Top title={t('Top songs')} items={s.songs} art /><div><Top title={t('Top artists')} items={s.artists.slice(0, 5)} /><Top title={t('Most requests')} items={s.people.slice(0, 5)} /></div></div>}
      {s && <p className="sub since">{t('Since {0}', new Date(s.since).toLocaleDateString())} · <button className="link" onClick={() => setAsking(true)}>{t('Reset statistics')}</button></p>}
      {asking && <Confirm title={t('Reset the statistics?')} text={t('Top songs, traffic and listening time go back to zero. This cannot be undone.')} action={t('Reset')} danger onClose={() => setAsking(false)} onYes={() => void ctx.run(rpc('stats.reset'), t('Statistics reset.'))} />}
    </>
  );
}
