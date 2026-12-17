import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AudioLines, ChartLine, Cog, LayoutDashboard, Library, Minus, Power, Search, Square, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { cmd, rpc, type BotState, type LogLine, type Playlist, type Prefs, type Settings } from './api';
import { getLang, setLang, t } from './i18n';
import { Dashboard } from './pages/Dashboard';
import { PlayerPage } from './pages/PlayerPage';
import { Playlists } from './pages/Playlists';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { StatsPage } from './pages/StatsPage';
import { startSampling } from './usage';
import { PlayerBar } from './PlayerBar';
import { Modal } from './ui';

export type Page = 'dashboard' | 'player' | 'playlists' | 'stats' | 'settings' | 'search';
export interface Ctx {
  state: BotState; receivedAt: number; playlists: Playlist[]; settings: Settings | null; prefs: Prefs | null; setPrefs: (p: Prefs) => void; reloadSettings: () => void; logs: LogLine[];
  /** Runs a request, reporting failures as a toast. Resolves to undefined when it failed. */
  run: <T>(p: Promise<T>, ok?: string | ((r: T) => string)) => Promise<T | undefined>;
  go: (p: Page) => void; channelId: string; setChannelId: (id: string) => void;
}

const EMPTY: BotState = { backend: 'starting', status: 'offline', error: null, ping: null, user: null, people: [], guilds: [], players: [] };
const NAV = [['dashboard', 'Dashboard', LayoutDashboard], ['player', 'Music player', AudioLines], ['playlists', 'Playlists', Library], ['stats', 'Statistics', ChartLine], ['settings', 'Settings', Cog]] as const;
export const STATUS = { offline: 'Offline', connecting: 'Connecting…', online: 'Online', reconnecting: 'Reconnecting…', error: 'Needs attention' };

export function App() {
  const [page, setPage] = useState<Page>('dashboard');
  const [{ state, receivedAt }, setState] = useState({ state: EMPTY, receivedAt: Date.now() });
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [prefs, takePrefs] = useState<Prefs | null>(null);
  const setPrefs = useCallback((p: Prefs) => { setLang(p.language); takePrefs(p); }, []);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [toasts, setToasts] = useState<{ id: number; text: string; bad: boolean }[]>([]);
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState({ q: '', n: 0 });
  const [channelId, setChannel] = useState(localStorage.getItem('channel') ?? '');
  const [closing, setClosing] = useState(false);

  const toast = useCallback((text: string, bad = false) => {
    const id = Math.random();
    setToasts((l) => [...l.slice(-2), { id, text, bad }]);
    setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), bad ? 7000 : 4000);
  }, []);
  const run = useCallback<Ctx['run']>(async (p, ok) => {
    try {
      const r = await p;
      if (ok) toast(typeof ok === 'string' ? ok : ok(r));
      return r;
    } catch (e) { toast(String(e), true); return undefined; }
  }, [toast]);
  const reloadSettings = useCallback(() => { cmd<Settings>('get_settings').then(setSettings).catch((e) => toast(String(e), true)); }, [toast]);

  useEffect(() => {
    const take = (s: BotState) => setState({ state: s, receivedAt: Date.now() });
    const subs = [
      listen<BotState>('state', (e) => take(e.payload)),
      listen<Playlist[]>('playlists', (e) => setPlaylists(e.payload)),
      listen<LogLine>('log', (e) => setLogs((l) => [...l.slice(-499), e.payload])),
    ];
    // Subscribe first, then load, so nothing that changes in between is missed.
    void Promise.all(subs).then(() => {
      void cmd<BotState>('bot_state').then(take);
      rpc<Playlist[]>('playlists').then(setPlaylists, () => { /* still starting: an event follows */ });
      reloadSettings();
    });
    const stopSampling = startSampling();
    // Re-sync the playback position now and then.
    const timer = setInterval(() => { if (!document.hidden) rpc<BotState>('state').then((s) => take({ ...s, backend: 'running' }), () => {}); }, 15000);
    return () => { clearInterval(timer); stopSampling(); subs.forEach((s) => void s.then((f) => f())); };
  }, [reloadSettings]);

  useEffect(() => { if (state.backend === 'running') rpc<Prefs>('prefs').then(setPrefs, () => {}); }, [state.backend, setPrefs]);

  // First run: there is nothing to do before a token exists.
  useEffect(() => { if (settings && !settings.hasToken) setPage((p) => (p === 'dashboard' ? 'settings' : p)); }, [settings?.hasToken]);

  const setChannelId = (id: string) => { setChannel(id); localStorage.setItem('channel', id); };
  const player = state.players.find((p) => p.current) ?? state.players[0];
  const control = (action: string, value?: unknown) => { if (player) void run(rpc('control', { action, value, guildId: player.guildId })); };
  const close = async (confirmed = false) => { if (!await cmd<boolean>('close_window', { confirmed })) setClosing(true); else setClosing(false); };
  const ctx: Ctx = { state, receivedAt, playlists, settings, prefs, setPrefs, reloadSettings, logs, run, go: setPage, channelId, setChannelId };
  const win = getCurrentWindow();
  const idle = state.status === 'offline' || state.status === 'error';

  return (
    <div className="app" key={getLang()}>
      <header className="title" data-tauri-drag-region>
        <span className="brand" data-tauri-drag-region><AudioLines /> DiscordMusic</span>
        <div className="win">
          <button aria-label={t('Minimize')} onClick={() => void win.minimize()}><Minus /></button>
          <button aria-label={t('Maximize')} onClick={() => void win.toggleMaximize()}><Square className="sq" /></button>
          <button aria-label={t('Close to tray')} className="x" onClick={() => void close()}><X /></button>
        </div>
      </header>
      <nav>
        {NAV.map(([id, label, Icon]) => <button key={id} className={page === id ? 'on' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}><Icon />{t(label)}</button>)}
        <div className="botbox">
          <span className={`dot ${state.status}`} /><div className="grow"><b>{state.user?.name ?? 'Bot'}</b><small>{state.backend === 'starting' ? t('Starting…') : t(STATUS[state.status])}</small></div>
          <button className="icon" title={idle ? t('Start bot') : t('Stop bot')} onClick={() => void run(cmd('bot_control', { action: idle ? 'start' : 'stop' }))}><Power /></button>
        </div>
      </nav>
      <main>
        <form className="search" onSubmit={(e) => { e.preventDefault(); if (query.trim()) { setSearched((s) => ({ q: query.trim(), n: s.n + 1 })); setPage('search'); } }}>
          <Search /><input aria-label={t('Search YouTube or paste a link')} placeholder={t('Search YouTube or paste a link…')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
        <div className="page" key={page}>
          {page === 'dashboard' && <Dashboard ctx={ctx} player={player} control={control} />}
          {page === 'player' && <PlayerPage ctx={ctx} player={player} control={control} />}
          {page === 'playlists' && <Playlists ctx={ctx} />}
          {page === 'stats' && <StatsPage ctx={ctx} />}
          {page === 'settings' && <SettingsPage ctx={ctx} />}
          {page === 'search' && <SearchPage key={searched.n} ctx={ctx} query={searched.q} />}
        </div>
      </main>
      <PlayerBar p={player} receivedAt={receivedAt} control={control} openPlayer={() => setPage('player')} />
      <div className="toasts" role="status">{toasts.map((x) => <div key={x.id} className={x.bad ? 'bad' : ''}>{x.text}</div>)}</div>
      {closing && (
        <Modal title={t('The bot keeps running')} onClose={() => setClosing(false)}>
          <p>{t('Closing this window leaves DiscordMusic in the system tray, next to the clock, and music keeps playing. To stop everything, right-click the tray icon and choose Exit completely.')}</p>
          <div className="btns"><button className="btn primary" autoFocus onClick={() => void close(true)}>{t('Got it')}</button></div>
        </Modal>
      )}
    </div>
  );
}
