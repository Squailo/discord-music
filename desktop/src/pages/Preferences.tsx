import { useState } from 'react';
import type { Ctx } from '../App';
import { rpc, size, type Access, type Prefs, type Rule } from '../api';
import { plural, t } from '../i18n';
import { Confirm, Modal, Switch } from '../ui';

const ACTIONS: [keyof Access, string, string][] = [
  ['play', 'Play playlists', 'Saved playlists and playlist links'],
  ['edit', 'Create and add songs', 'Make playlists and put songs in them'],
  ['remove', 'Remove songs and delete', 'From any saved playlist'],
];
const WHO: [Rule['who'], string][] = [['everyone', 'Everyone'], ['owner', 'Its creator and administrators'], ['admins', 'Only administrators'], ['chosen', 'People and roles I choose']];

function Picker({ ctx, rule, title, onSave, onClose }: { ctx: Ctx; rule: Rule; title: string; onSave: (ids: string[]) => void; onClose: () => void }) {
  const [ids, setIds] = useState(new Set(rule.ids));
  const [find, setFind] = useState('');
  const roles = ctx.state.guilds.flatMap((g) => g.roles.map((r) => ({ id: r.id, name: r.name, sub: ctx.state.guilds.length > 1 ? `${t('Role')} · ${g.name}` : t('Role') })));
  const all = [...roles, ...ctx.state.people.map((p) => ({ ...p, sub: t('Person') }))].filter((x) => x.name.toLowerCase().includes(find.trim().toLowerCase()));
  const flip = (id: string) => setIds((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Modal title={title} onClose={onClose}>
      <input autoFocus aria-label={t('Find a person or role')} placeholder={t('Find a person or role')} value={find} onChange={(e) => setFind(e.target.value)} />
      <div className="pick">{all.map((x) => <label key={x.id}><input type="checkbox" checked={ids.has(x.id)} onChange={() => flip(x.id)} /><b>{x.name}</b><small>{x.sub}</small></label>)}</div>
      <p className="sub">{t('People appear here once they use the bot or join a voice channel while it is online.')}</p>
      <div className="btns"><button className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn primary" onClick={() => { onSave([...ids]); onClose(); }}>{t('Save')}</button></div>
    </Modal>
  );
}

export function Preferences({ ctx }: { ctx: Ctx }) {
  const { prefs: p, setPrefs, run } = ctx;
  const [picking, setPicking] = useState<keyof Access | null>(null);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!p) return null;
  const save = async (change: Partial<Pick<Prefs, 'language' | 'access' | 'cache'>>) => { const n = await run(rpc<Prefs>('prefs.set', change)); if (n) setPrefs(n); };
  const rule = (k: keyof Access, r: Rule) => void save({ access: { ...p.access, [k]: r } });
  return (
    <>
      <section className="card">
        <h3>{t('Language')}</h3>
        <div className="seg" role="radiogroup" aria-label={t('Language')}>{([['es', 'Español'], ['en', 'English']] as const).map(([l, name]) => <button key={l} role="radio" aria-checked={p.language === l} className={p.language === l ? 'on' : ''} onClick={() => void save({ language: l })}>{name}</button>)}</div>
        <p className="sub">{t('For this app and for what the bot writes in Discord. Commands stay the same.')}</p>
      </section>
      <section className="card">
        <h3>{t('Who can use playlists')}</h3>
        <p className="sub">{t('Applies to commands in Discord. Server administrators can always do everything.')}</p>
        {ACTIONS.map(([k, label, hint]) => (
          <div className="rule" key={k}><span><b>{t(label)}</b><small>{t(hint)}</small></span>
            <select aria-label={t(label)} value={p.access[k].who} onChange={(e) => { const who = e.target.value as Rule['who']; rule(k, { ...p.access[k], who }); if (who === 'chosen') setPicking(k); }}>
              {WHO.filter(([w]) => w !== 'owner' || k === 'remove').map(([w, name]) => <option key={w} value={w}>{t(name)}</option>)}
            </select>
            {p.access[k].who === 'chosen' && <button className="btn" onClick={() => setPicking(k)}>{t('Choose ({0})', p.access[k].ids.length)}</button>}
          </div>))}
      </section>
      <section className="card">
        <h3>{t('Songs on this computer')}</h3>
        <Switch label={t('Keep songs on this computer')} hint={t('They start at once and are not downloaded again')} on={p.cache.enabled} onChange={(enabled) => void save({ cache: { ...p.cache, enabled } })} />
        <div className="rule"><span><b>{t('Space limit')}</b><small>{t('When full, the songs played longest ago go first')}</small></span>
          <select aria-label={t('Space limit')} value={p.cache.limitMb} onChange={(e) => void save({ cache: { ...p.cache, limitMb: Number(e.target.value) } })}>{[1, 2, 5, 10, 20, 50].map((g) => <option key={g} value={g * 1024}>{g} GB</option>)}</select></div>
        <p className="sub">{t('In use: {0}, {1}.', size(p.songs.usedBytes), plural(p.songs.songs, 'song'))} {p.songs.songs > 0 && <button className="link" onClick={() => setClearing(true)}>{t('Delete all')}</button>}</p>
      </section>
      <section className="card">
        <h3>{t('Live streams')} <small>{t('optional')}</small></h3>
        {p.live ? <p className="sub">{t('Installed. The bot can play live streams.')}</p> : <>
          <p className="sub">{t('Only needed to play live streams, such as 24-hour radios. Downloads about 180 MB and uses 130 MB on disk.')}</p>
          <div className="btns left"><button className="btn" disabled={busy} onClick={async () => { setBusy(true); const n = await run(rpc<Prefs>('live.install'), t('Live streams are ready.')); if (n) setPrefs(n); setBusy(false); }}>{busy ? t('Downloading…') : t('Install')}</button></div></>}
      </section>
      {picking && <Picker ctx={ctx} rule={p.access[picking]} title={t(ACTIONS.find(([k]) => k === picking)![1])} onClose={() => setPicking(null)} onSave={(ids) => rule(picking, { who: 'chosen', ids })} />}
      {clearing && <Confirm title={t('Delete the saved songs?')} text={t('{0} will be freed. Playlists are not affected; the songs are downloaded again when played.', size(p.songs.usedBytes))} action={t('Delete all')} danger onClose={() => setClearing(false)} onYes={async () => { const n = await run(rpc<Prefs>('cache.clear')); if (n) setPrefs(n); }} />}
    </>
  );
}
