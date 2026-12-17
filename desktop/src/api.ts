import { invoke } from '@tauri-apps/api/core';
import { plural, t, type Lang } from './i18n';

export type Provider = 'youtube' | 'spotify';
export type RepeatMode = 'off' | 'song' | 'queue';
export interface Track { title: string; artist: string; url: string; provider: Provider; durationMs: number | null; thumbnail: string | null }
export interface SavedTrack extends Track { id: string }
export interface QueueItem extends Track { uid: string; requestedBy: string }
export interface Playlist { id: string; name: string; updatedAt: string; tracks: SavedTrack[] }
export interface Player {
  guildId: string; channelId: string; current: QueueItem | null; positionMs: number; paused: boolean; loading: boolean;
  waitingUntil: number | null; volume: number; repeat: RepeatMode; queue: QueueItem[]; queueLength: number;
}
export interface BotState {
  backend: 'starting' | 'running' | 'restarting' | 'failed';
  status: 'offline' | 'connecting' | 'online' | 'reconnecting' | 'error';
  error: string | null; ping: number | null;
  user: { id: string; name: string; avatar: string } | null;
  startedAt?: number; blockedUntil?: number | null; people: { id: string; name: string }[];
  guilds: { id: string; name: string; roles: { id: string; name: string }[]; channels: { id: string; name: string; listeners: number }[] }[];
  players: Player[];
}
export interface Settings { connectOnLaunch: boolean; startWithWindows: boolean; spotifyId: string | null; hasToken: boolean; hasSpotifySecret: boolean; version: string }
export interface LogLine { time: string; level: string; message: string }
export interface AddResult { added: number; duplicates: number; skipped: number; note: string | null }

export const rpc = <T = void>(method: string, params: Record<string, unknown> = {}) => invoke<T>('rpc', { method, params });
export const cmd = <T = void>(name: string, args?: Record<string, unknown>) => invoke<T>(name, args);

export const fmt = (ms: number | null) => {
  if (ms == null) return 'live';
  const s = Math.floor(ms / 1000);
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
};
export interface Rule { who: 'everyone' | 'admins' | 'owner' | 'chosen'; ids: string[] }
export interface Access { play: Rule; edit: Rule; remove: Rule }
export interface Songs { enabled: boolean; limitMb: number; usedBytes: number; songs: number }
export interface Prefs { language: Lang; access: Access; cache: { enabled: boolean; limitMb: number }; songs: Songs; live: boolean }
export interface Counted { name: string; plays: number; ms: number; url?: string; thumbnail?: string | null }
interface Day { down: number; up: number; ms: number; plays: number }
export interface ServerStats {
  since: string; songs: Counted[]; artists: Counted[]; people: Counted[]; fromDisk: number; fromWeb: number; failed: number;
  today: Day; month: Day; total: Day; speed: { down: number; up: number }; songsOnDisk: Songs; startedAt: number;
}
export const size = (b: number) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 10485760 ? `${Math.round(b / 1048576)} MB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
export const isLink = (s: string) => /^(https?:\/\/|www\.|spotify:)/i.test(s.trim());
export const describeAdd = (r: AddResult, to: string) => [
  r.added ? t('{0} added to {1}.', plural(r.added), to) : t('Already in {0}.', to),
  r.added && r.duplicates ? t('Skipped: {0}.', plural(r.duplicates, 'duplicate')) : '',
  r.skipped ? t('Skipped: {0}.', plural(r.skipped, 'unavailable track')) : '',
  r.note ?? '',
].filter(Boolean).join(' ');
