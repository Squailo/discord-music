import { ListMusic, Pause, Play, Repeat, Repeat1, Shuffle, SkipForward, Square, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fmt, type Player } from './api';
import { t } from './i18n';
import { Art } from './ui';

/** The backend reports the position on every change; between reports it is advanced locally. */
export function usePosition(p: Player | undefined, receivedAt: number) {
  const [, tick] = useState(0);
  const running = !!p?.current && !p.paused && !p.loading;
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(i);
  }, [running]);
  if (!p?.current) return 0;
  const pos = p.positionMs + (running ? Date.now() - receivedAt : 0);
  return p.current.durationMs ? Math.min(pos, p.current.durationMs) : pos;
}

export type Control = (action: string, value?: unknown) => void;

export function Transport({ p, control, big }: { p: Player | undefined; control: Control; big?: boolean }) {
  const on = !!p?.current;
  const RepeatIcon = p?.repeat === 'song' ? Repeat1 : Repeat;
  const next = p?.repeat === 'off' ? 'song' : p?.repeat === 'song' ? 'queue' : 'off';
  return (
    <div className={`transport ${big ? 'big' : ''}`}>
      <button title={t('Shuffle the queue')} disabled={!p || p.queueLength < 2} onClick={() => control('shuffle')}><Shuffle /></button>
      <button title={t('Stop and clear the queue')} disabled={!on} onClick={() => control('stop')}><Square /></button>
      <button className="pp" title={p?.paused ? t('Resume') : t('Pause')} disabled={!on} onClick={() => control(p?.paused ? 'resume' : 'pause')}>{on && !p?.paused ? <Pause /> : <Play />}</button>
      <button title={t('Skip')} disabled={!on} onClick={() => control('skip')}><SkipForward /></button>
      <button title={t('Repeat: {0}', t(p?.repeat ?? 'off'))} className={p && p.repeat !== 'off' ? 'lit' : ''} disabled={!p} onClick={() => control('repeat', next)}><RepeatIcon />{p?.repeat === 'queue' && <i>∞</i>}</button>
    </div>
  );
}

export function Volume({ p, control }: { p: Player | undefined; control: Control }) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? p?.volume ?? 80;
  useEffect(() => { if (drag != null && p?.volume === drag) setDrag(null); }, [p?.volume, drag]);
  const Icon = v === 0 ? VolumeX : v < 50 ? Volume1 : Volume2;
  return (
    <label className="volume" title={t('Volume {0}%', v)}><Icon />
      <input type="range" aria-label={t('Volume')} min={0} max={100} value={v} disabled={!p} style={{ '--v': `${v}%` } as React.CSSProperties}
        onChange={(e) => { const n = Number(e.target.value); setDrag(n); control('volume', n); }} />
    </label>
  );
}

export function PlayerBar({ p, receivedAt, control, openPlayer }: { p: Player | undefined; receivedAt: number; control: Control; openPlayer: () => void }) {
  const pos = usePosition(p, receivedAt);
  const song = p?.current;
  return (
    <footer className="bar">
      <div className={`progress ${p?.loading ? 'loading' : ''}`}><div style={{ width: song?.durationMs ? `${(pos / song.durationMs) * 100}%` : 0 }} /></div>
      <div className="now">
        <Art src={song?.thumbnail} />
        <div className="grow"><div className="t">{song?.title ?? (p?.waitingUntil ? t('Waiting for YouTube') : t('Nothing is playing'))}</div><div className="sub">{song ? (p?.loading ? t('Loading…') : song.artist) : t('Pick a playlist or search for a song')}</div></div>
      </div>
      <Transport p={p} control={control} />
      <div className="right">
        <span className="time">{song ? `${fmt(pos)} / ${fmt(song.durationMs)}` : ''}</span>
        <Volume p={p} control={control} />
        <button className="icon" title={t('Show the queue')} onClick={openPlayer}><ListMusic /></button>
      </div>
    </footer>
  );
}
