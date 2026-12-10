// How a variant configures the media module: its host (host.ts) and the tool settings (yt-dlp,
// ffmpeg). Call configureMedia once at startup, before any op or job uses the module. Settings
// are read on each use, so a variant may change them at runtime (tests do).

import type { MediaHost } from './host.ts';

export interface MediaSettings {
  /** yt-dlp binary. */
  ytDlpPath: string;
  /** A Netscape cookies.txt every yt-dlp run copies, when the team has no stored sign-in. */
  ytDlpCookiesFile: string | undefined;
  /** Proxy URL for every yt-dlp run (`--proxy`). */
  ytDlpProxy: string | undefined;
  /** JS runtime yt-dlp solves YouTube's challenges with (`--js-runtimes`); null: yt-dlp's default. */
  ytDlpJsRuntime: string | null;
  /** Extra yt-dlp arguments for every run. */
  ytDlpExtraArgs: string[];
  /** Whether YouTube downloads are enabled at all. */
  youtubeEnabled: boolean;
  /** ffmpeg binary (waveform peaks, compilations). */
  ffmpegPath: string;
}

let currentHost: MediaHost | null = null;
let currentSettings: (() => MediaSettings) | null = null;

/** Wire the media module to a variant. */
export function configureMedia(host: MediaHost, settings: () => MediaSettings): void {
  currentHost = host;
  currentSettings = settings;
}

/** The variant's host (throws when the module was not configured). */
export function mediaHost(): MediaHost {
  if (!currentHost) throw new Error('media module used before configureMedia()');
  return currentHost;
}

/** The current tool settings (throws when the module was not configured). */
export function mediaSettings(): MediaSettings {
  if (!currentSettings) throw new Error('media module used before configureMedia()');
  return currentSettings();
}
