// Where the media module stores its objects. Recordings and their waveform peaks live under the
// variant's per-source prefix (AutoLogger: `sessions/<sessionId>/`, which sessions.delete removes
// whole), compilations under the per-space prefix (`shows/<showId>/`). Keep these in step with
// the variant's prefixes (apps/autologger/server/src/storageKeys.ts).

const EXT_BY_MIME: Record<string, string> = {
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'video/quicktime': 'mov',
};

export function extForMime(mime: string, fileName?: string | null): string {
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const known = EXT_BY_MIME[base];
  if (known) return known;
  const fromName = fileName?.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  return fromName ? fromName.toLowerCase() : 'bin';
}

/** A recording's audio (or video) object. */
export function recordingKeyFor(sourceId: string, recordingId: string, ext: string): string {
  return `sessions/${sourceId}/${recordingId}.${ext}`;
}

/** The waveform peaks object of a recording, next to its audio (see waveform.ts). */
export function peaksKeyFor(sourceId: string, recordingId: string): string {
  return `sessions/${sourceId}/${recordingId}.peaks.json`;
}

/** The MP4 of a video compilation (compilations.*). */
export function compilationKeyFor(spaceId: string, compilationId: string): string {
  return `shows/${spaceId}/compilations/${compilationId}.mp4`;
}
