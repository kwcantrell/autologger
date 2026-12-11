// @nrvo/transcripts: transcripts v2 (docs/developers/transcripts-v2.md) — immutable STT runs,
// a time-anchored edit layer, the derived read model (turns, spans), team speakers, the legacy
// migration, transcript rules and imports. Generic over the variant's nouns: a transcript belongs
// to a *source* (AutoLogger: a session) made of *recordings* (audio segments), and everything
// outside the module's own tables is reached through the host (host.ts).
//
// Its tables are at `@nrvo/transcripts/schema`. Importing this entry registers nothing. The
// ops register when the variant imports `@nrvo/transcripts/ops/transcript` (in its op
// order), after calling `configureTranscripts`.

export * from './changes.ts';
export * from './cleanup.ts';
export * from './clock.ts';
export * from './config.ts';
export * from './contract/index.ts';
export * from './core.ts';
export * from './edits.ts';
export * from './host.ts';
export * from './lock.ts';
export * from './migrateV2.ts';
export * from './read.ts';
export * from './resolve.ts';
export * from './rules.ts';
export * from './runs.ts';
export { TRANSCRIPTS_SCHEMA, transcripts } from './schema.ts';
export * from './since.ts';
export * from './stt.ts';
export * from './sttCallback.ts';
export * from './sttJob.ts';
export * from './sttProfile.ts';
export * from './transcriptImport.ts';
export * from './turns.ts';
export * from './voiceprints.ts';
export * from './words.ts';
