import { ExternalLink, FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Ctx } from '../App';
import { cmd, rpc } from '../api';
import { t } from '../i18n';
import { Switch } from '../ui';
import { Preferences } from './Preferences';

export function SettingsPage({ ctx }: { ctx: Ctx }) {
  const { settings: s, run, reloadSettings, state } = ctx;
  const [token, setToken] = useState('');
  const [sid, setSid] = useState('');
  const [secret, setSecret] = useState('');
  const [engine, setEngine] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => { setSid(s?.spotifyId ?? ''); }, [s?.spotifyId]);
  useEffect(() => { if (state.backend === 'running') rpc<string>('ytdlp.version').then(setEngine, () => {}); }, [state.backend]);
  if (!s) return <h1>{t('Settings')}</h1>;
  const open = (target: string) => void run(cmd('open_link', { target }));
  const options = (o: Partial<typeof s>) => { const n = { ...s, ...o }; void run(cmd('set_options', { connectOnLaunch: n.connectOnLaunch, startWithWindows: n.startWithWindows })).then(reloadSettings); };
  const ok = async (p: Promise<unknown>, text: string) => { let good = false; await run(p.then(() => { good = true; }), text); reloadSettings(); return good; };

  const saveToken = async (start: boolean) => {
    if (!await ok(cmd('save_token', { token }), t('Bot token saved.'))) return;
    setToken('');
    if (start) { await run(cmd('bot_control', { action: 'start' })); ctx.go('dashboard'); }
  };
  const saveSpotify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('spotify');
    if (await ok(cmd('save_spotify', { id: sid, secret }), sid.trim() ? t('Spotify credentials saved.') : t('Spotify credentials removed.'))) {
      setSecret('');
      if (sid.trim()) await run(rpc('spotify.test'), t('Spotify accepted the credentials.'));
    }
    setBusy('');
  };
  const update = async () => { setBusy('engine'); const v = await run(rpc<string>('ytdlp.update'), (x) => t('YouTube engine is up to date ({0}).', x)); if (v) setEngine(v); setBusy(''); };

  return (
    <>
      <h1>{t('Settings')}</h1>
      <section className="card">
        <h3>{t('Discord bot')}</h3>
        {!s.hasToken && <ol className="steps">
          <li><button className="link" onClick={() => open('portal')}>{t('Open the Discord Developer Portal')} <ExternalLink /></button> {t('and create an application.')}</li>
          <li>{t('On its Bot page, turn on Message Content Intent, then press Reset Token and copy the token.')}</li>
          <li>{t('Paste the token here and start the bot. The dashboard then offers to invite it to your server.')}</li>
        </ol>}
        <form className="tools" onSubmit={(e) => { e.preventDefault(); void saveToken(true); }}>
          <input type="password" autoComplete="off" aria-label={t('Bot token')} placeholder={s.hasToken ? t('A token is saved. Paste a new one to replace it') : t('Bot token')} value={token} onChange={(e) => setToken(e.target.value)} />
          <button className="btn primary" disabled={!token.trim()}>{t('Save and start')}</button>
          {s.hasToken && <button type="button" className="btn" onClick={() => void ok(cmd('save_token', { token: '' }), t('Bot token removed.'))}>{t('Remove')}</button>}
        </form>
        <p className="sub">{t('Encrypted with your Windows account.')} {s.hasToken && <><button className="link" onClick={() => open('portal')}>{t('Developer Portal')}</button>{state.user && <> · <button className="link" onClick={() => open('invite')}>{t('Invite the bot to a server')}</button></>}</>}</p>
      </section>
      <Preferences ctx={ctx} />
      <section className="card">
        <h3>{t('Startup')}</h3>
        <Switch label={t('Start with Windows')} hint={t('Opens quietly in the system tray when you sign in')} on={s.startWithWindows} onChange={(v) => options({ startWithWindows: v })} />
        <Switch label={t('Start the bot automatically')} hint={t('Connects to Discord as soon as the app opens')} on={s.connectOnLaunch} onChange={(v) => options({ connectOnLaunch: v })} />
      </section>
      <section className="card">
        <h3>Spotify <small>{t('optional')}</small></h3>
        <p className="sub">{t('Spotify links already work without this, with playlists limited to about their first 100 tracks. Your own credentials may lift that limit, depending on the access Spotify gives your app.')} <button className="link" onClick={() => open('spotify')}>{t('Get credentials')}</button></p>
        <form className="tools" onSubmit={(e) => void saveSpotify(e)}>
          <input aria-label={t('Spotify client ID')} placeholder="Client ID" value={sid} onChange={(e) => setSid(e.target.value)} />
          <input type="password" autoComplete="off" aria-label={t('Spotify client secret')} placeholder={s.hasSpotifySecret ? t('Secret saved') : t('Client secret')} value={secret} onChange={(e) => setSecret(e.target.value)} />
          <button className="btn" disabled={busy === 'spotify' || (sid.trim() ? !secret.trim() && !s.hasSpotifySecret : !s.spotifyId)}>{busy === 'spotify' ? t('Checking…') : t('Save')}</button>
        </form>
      </section>
      <section className="card">
        <h3>{t('About')}</h3>
        <dl><dt>{t('App version')}</dt><dd>{s.version}</dd><dt>{t('Bot process')}</dt><dd>{t(state.backend)}</dd><dt>{t('YouTube engine')}</dt><dd>yt-dlp {engine || '…'} <button className="link" disabled={busy === 'engine'} onClick={() => void update()}>{busy === 'engine' ? t('Updating…') : t('Update now')}</button></dd></dl>
        <p className="sub">{t('The YouTube engine updates itself daily. If songs stop playing, update it here first.')}</p>
      </section>
      <section className="card"><LogView ctx={ctx} openFolder={() => open('logs')} /></section>
    </>
  );
}

function LogView({ ctx, openFolder }: { ctx: Ctx; openFolder: () => void }) {
  const [old, setOld] = useState<string[]>([]);
  const ref = useRef<HTMLPreElement>(null);
  // The file already holds every line, so reading it again covers both history and what just arrived.
  useEffect(() => { void cmd<string[]>('read_log').then(setOld); }, [ctx.logs]);
  useEffect(() => { ref.current?.scrollTo(0, ref.current.scrollHeight); }, [old]);
  return (
    <>
      <h3>{t('Log')} <button className="link end" onClick={openFolder}><FolderOpen /> {t('Open folder')}</button></h3>
      <pre className="log" ref={ref} tabIndex={0}>{old.length ? old.map((l, i) => <div key={i} className={/Z error/.test(l) ? 'error' : /Z warn/.test(l) ? 'warn' : ''}>{l}</div>) : t('Nothing logged yet.')}</pre>
    </>
  );
}
