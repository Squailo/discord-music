import { tr } from './i18n.ts';
export type Provider = 'youtube' | 'spotify';

export interface Track {
  title: string;
  artist: string;
  /** Canonical page URL (YouTube video or Spotify track). */
  url: string;
  provider: Provider;
  durationMs: number | null;
  thumbnail: string | null;
  /** Resolved YouTube video for tracks whose provider has no playable audio. */
  playUrl?: string;
}

export interface SavedTrack extends Track {
  id: string;
  addedAt: string;
}

export interface Playlist {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** Discord user who created it; absent when it was made in the desktop app. */
  createdBy?: string;
  tracks: SavedTrack[];
}

export type RepeatMode = 'off' | 'song' | 'queue';

export interface QueueItem extends Track {
  uid: string;
  requestedBy: string;
  requesterId?: string;
}

export interface Resolved {
  kind: 'track' | 'playlist';
  title: string | null;
  tracks: Track[];
  /** Entries that exist in the source but could not be loaded (private, deleted, over a limit). */
  skipped: number;
  note?: string;
}

/** An error whose message is safe and useful to show to the user as is. */
export class UserError extends Error {}

/** YouTube is refusing this connection for now. Nothing is requested again until the given time. */
export class BlockedError extends UserError {
  readonly until: number;
  constructor(until: number) {
    super(tr('YouTube is temporarily blocking requests from this network.'));
    this.until = until;
  }
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
