// AutoLogger's client-only UI state (stores from @autologger/ui): the active team/show, the
// shell's transport tint and the open overlays. Server data lives in TanStack Query.

import { createStore } from '@autologger/ui';

const safeGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const safeSet = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};

// ── active team / show (persisted per browser) ──────────────────────

export interface ActiveScope {
  teamId: string | null;
  showId: string | null;
}

export const activeScope = createStore<ActiveScope>({
  teamId: safeGet('al.activeTeam'),
  showId: safeGet('al.activeShow'),
});
activeScope.subscribe(() => {
  const v = activeScope.get();
  safeSet('al.activeTeam', v.teamId);
  safeSet('al.activeShow', v.showId);
});

// ── transport status published by the open workspace ────────────────

export type TransportTint = 'stopped' | 'rolling' | 'recording' | 'playback';
export const TRANSPORT_LABEL: Record<TransportTint, string> = {
  stopped: 'STOPPED',
  rolling: 'ROLLING',
  recording: 'REC',
  playback: 'PLAY',
};

export interface TransportStatus {
  state: TransportTint;
  sessionId: string | null;
  title: string | null;
}
export const transportStatus = createStore<TransportStatus>({
  state: 'stopped',
  sessionId: null,
  title: null,
});

// ── shell overlays ──────────────────────────────────────────────────

export type SettingsSection =
  | 'profile'
  | 'companion'
  | 'agents'
  | 'members'
  | 'shows'
  | 'team'
  | 'show-details'
  | 'event-buttons'
  | 'admin';

export const settingsOpen = createStore<SettingsSection | null>(null);
/** The New session dialog: closed, opened to create a session, or opened from Import. */
export const newSessionOpen = createStore<false | 'session' | 'import'>(false);
export const shortcutsOpen = createStore<boolean>(false);
export const paletteOpen = createStore<boolean>(false);
