import { Play, RotateCw, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { STATUS, type Ctx } from '../App';
import { cmd, size, type Player } from '../api';
import { Transport, type Control } from '../PlayerBar';
import { history, type Sample } from '../usage';
import { plural, t } from '../i18n';
import { Art, Row } from '../ui';

export function ChannelPicker({ ctx }: { ctx: Ctx }) {
  const { guilds } = ctx.state;
  const known = guilds.some((g) => g.channels.some((c) => c.id === ctx.channelId));
  return (
    <select aria-label={t('Voice channel for playback')} value={known ? ctx.channelId : ''} onChange={(e) => ctx.setChannelId(e.target.value)} disabled={!guilds.length}>
      <option value="">{t('Automatic (where people are)')}</option>
      {guilds.map((g) => <optgroup key={g.id} label={g.name}>{g.channels.map((c) => <option key={c.id} value={c.id}>{c.name}{c.listeners ? ` (${t('{0} listening', c.listeners)})` : ''}</option>)}</optgroup>)}
    </select>
  );
}

export function Dashboard({ ctx, player, control }: { ctx: Ctx; player: Player | undefined; control: Control }) {
  const { state, run } = ctx;
  const [usage, setUsage] = useState<Sample | undefined>(history().at(-1));
  useEffect(() => {
    const load = () => setUsage(history().at(-1));
    const i = setInterval(load, 1000);
    return () => clearInterval(i);
  }, []);
  const guild = state.guilds.find((g) => g.id === player?.guildId);
  const channel = guild?.channels.find((c) => c.id === player?.channelId);
  const idle = state.status === 'offline' || state.status === 'error';
  const act = (action: string) => void run(cmd('bot_control', { action }));
  const song = player?.current;

  return (
    <>
      <h1>{t('Dashboard')}</h1>
      <section className="card hero">
        {state.user ? <img className="avatar" src={state.user.avatar} alt="" /> : <span className="avatar" />}
        <div className="grow">
          <h2>{state.user?.name ?? t('Your bot')}</h2>
          <p><span className={`dot ${state.status}`} /> {t(STATUS[state.status])}{state.ping != null && ` · ${state.ping} ms`}{state.user && ` · ${plural(state.guilds.length, 'server')}`}</p>
        </div>
        {idle ? <button className="btn primary" onClick={() => act('start')}><Play /> {t('Start bot')}</button> : <button className="btn" onClick={() => act('stop')}><Square /> {t('Stop')}</button>}
        <button className="btn" disabled={idle} onClick={() => act('restart')}><RotateCw /> {t('Restart')}</button>
      </section>
      {state.error && <div className="notice">{state.error}</div>}
      {state.blockedUntil && <div className="notice">{t('YouTube is blocking requests from this connection for now. The bot tries again at {0}; saved songs still play.', new Date(state.blockedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>}
      {state.status === 'online' && !state.guilds.length && <div className="notice">{t('The bot is online but is not in any server yet.')} <button className="link" onClick={() => void run(cmd('open_link', { target: 'invite' }))}>{t('Invite it to your server')}</button></div>}
      <div className="stats">
        <div className="card"><small>{t('Server')}</small><b>{guild?.name ?? t('Not connected')}</b></div>
        <div className="card"><small>{t('Voice channel')}</small><b>{channel ? channel.name : t('None')}</b></div>
        <div className="card"><small>{t('Processor')}</small><b>{usage ? `${usage.cpu.toFixed(1)}%` : '…'}</b></div>
        <div className="card"><small>{t('Memory')}</small><b>{usage ? size(usage.bot + usage.tools + usage.window) : '…'}</b></div>
      </div>
      <div className="two">
        <section className="card">
          <h3>{t('Now playing')}</h3>
          {song ? <div className="mini"><Art src={song.thumbnail} className="wide" /><div className="t">{song.title}</div><div className="sub">{song.artist}</div><Transport p={player} control={control} /></div> : <p className="empty">{t('Nothing is playing.')}</p>}
          <label className="field"><span>{t('Play from this app in')}</span><ChannelPicker ctx={ctx} /></label>
        </section>
        <section className="card">
          <h3>{t('Up next')} {player?.queueLength ? <small>{plural(player.queueLength)}</small> : null}</h3>
          {player?.queue.length ? <ul className="list compact">{player.queue.slice(0, 6).map((q, i) => <Row key={q.uid} index={i + 1} track={q} />)}</ul> : <p className="empty">{t('The queue is empty. Type !play in Discord or start a playlist here.')}</p>}
          {(player?.queueLength ?? 0) > 6 && <button className="link" onClick={() => ctx.go('player')}>{t('Show the whole queue')}</button>}
        </section>
      </div>
    </>
  );
}
