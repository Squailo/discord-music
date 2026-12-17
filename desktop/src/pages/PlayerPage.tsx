import { LogOut, X } from 'lucide-react';
import type { Ctx } from '../App';
import { fmt, type Player } from '../api';
import { plural, t } from '../i18n';
import { Transport, usePosition, type Control } from '../PlayerBar';
import { Art, Badge, Row } from '../ui';
import { ChannelPicker } from './Dashboard';

export function PlayerPage({ ctx, player: p, control }: { ctx: Ctx; player: Player | undefined; control: Control }) {
  const pos = usePosition(p, ctx.receivedAt);
  const song = p?.current;
  const guild = ctx.state.guilds.find((g) => g.id === p?.guildId);
  return (
    <>
      <h1>{t('Music player')}</h1>
      <section className="stage">
        <Art src={song?.thumbnail} className="cover" />
        <div className="grow">
          {song ? <><Badge p={song.provider} /><h2>{song.title}</h2><p>{song.artist}</p><p className="sub">{p?.loading ? t('Loading…') : `${fmt(pos)} / ${fmt(song.durationMs)}`} · {t('Requested by {0}', song.requestedBy)}</p></>
            : <><h2>{p?.waitingUntil ? t('Waiting for YouTube') : t('Nothing is playing')}</h2><p className="sub">{t('Search for a song above, or start a playlist.')}</p></>}
          <Transport p={p} control={control} big />
          <div className="inline">
            {p ? <><span className="sub">{guild?.channels.find((c) => c.id === p.channelId)?.name} · {guild?.name}</span><button className="link" onClick={() => control('leave')}><LogOut /> {t('Leave channel')}</button></> : <ChannelPicker ctx={ctx} />}
          </div>
        </div>
      </section>
      <h3>{t('Queue')} {p?.queueLength ? <small>{plural(p.queueLength)}</small> : null}</h3>
      {p?.queue.length ? <ul className="list">{p.queue.map((q, i) => <Row key={q.uid} index={i + 1} track={q}><button className="icon" title={t('Remove from queue')} onClick={() => control('remove', q.uid)}><X /></button></Row>)}</ul> : <p className="empty">{t('Nothing is queued.')}</p>}
      {p && p.queueLength > p.queue.length && <p className="sub">{t('And {0} more.', p.queueLength - p.queue.length)}</p>}
    </>
  );
}
