// How a variant configures the transcripts module: its host (host.ts). Call configureTranscripts
// once at startup, before any op runs or any job uses the module.

import type { TranscriptsHost } from './host.ts';

let current: TranscriptsHost | null = null;

/** Wire the transcripts module to a variant. */
export function configureTranscripts(host: TranscriptsHost): void {
  current = host;
}

/** The variant's host (throws when the module was not configured). */
export function transcriptsHost(): TranscriptsHost {
  if (!current) throw new Error('transcripts module used before configureTranscripts()');
  return current;
}
