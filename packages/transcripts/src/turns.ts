// Read-model rows as the wire shapes agents and the web read.

import type { TranscriptTurn } from './contract/types.ts';
import type { transcriptTurns } from './schema.ts';

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function toTranscriptTurn(r: typeof transcriptTurns.$inferSelect): TranscriptTurn {
  return {
    id: r.id,
    sessionId: r.sessionId,
    audioSegmentId: r.audioSegmentId,
    startSec: r.startSec,
    endSec: r.endSec,
    speaker: r.speaker,
    speakerId: r.speakerId,
    text: r.text,
    words: r.words,
    edited: r.edited,
    provisional: r.provisional,
  };
}
