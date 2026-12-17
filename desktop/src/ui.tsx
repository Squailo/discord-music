import { Music } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Provider, Track } from './api';
import { t } from './i18n';

export function Art({ src, className = '' }: { src: string | null | undefined; className?: string }) {
  const [bad, setBad] = useState<string | null>(null);
  return <div className={`art ${className}`}>{src && bad !== src ? <img src={src} alt="" draggable={false} loading="lazy" onError={() => setBad(src)} /> : <Music />}</div>;
}

export const Badge = ({ p }: { p: Provider }) => <span className={`badge ${p}`}>{p === 'youtube' ? 'YouTube' : 'Spotify'}</span>;

export function Row({ index, track, children, active }: { index?: number; track: Track; children?: ReactNode; active?: boolean }) {
  return (
    <li className={`row ${active ? 'active' : ''}`}>
      {index != null && <span className="num">{index}</span>}
      <Art src={track.thumbnail} />
      <div className="grow"><div className="t">{track.title}</div><div className="sub">{track.artist}</div></div>
      <Badge p={track.provider} />
      <span className="dur">{track.durationMs == null ? t('live') : new Date(track.durationMs).toISOString().slice(track.durationMs >= 3600e3 ? 11 : 14, 19).replace(/^0/, '')}</span>
      <div className="acts">{children}</div>
    </li>
  );
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}

export function NameDialog({ title, action, initial = '', onSubmit, onClose }: { title: string; action: string; initial?: string; onSubmit: (name: string) => Promise<boolean>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={async (e) => { e.preventDefault(); if (name.trim() && await onSubmit(name)) onClose(); }}>
        <input autoFocus aria-label={t('Playlist name')} placeholder={t('Playlist name')} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        <div className="btns"><button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" disabled={!name.trim()}>{action}</button></div>
      </form>
    </Modal>
  );
}

export function Confirm({ title, text, action, danger, onYes, onClose }: { title: string; text: string; action: string; danger?: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <p>{text}</p>
      <div className="btns"><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={() => { onClose(); onYes(); }}>{action}</button></div>
    </Modal>
  );
}

export const Switch = ({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) => (
  <label className="switch"><span><b>{label}</b>{hint && <small>{hint}</small>}</span><input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} /></label>
);
