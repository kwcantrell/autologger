// AutoLogger's client for the transcription service (apps/stt): the transcripts module's client
// (packages/transcripts/src/stt.ts) with this server's STT_URL and STT_TOKEN. AutoLogger polls job
// status; it does not receive the service's callbacks (see transcripts-v2.md, phase 2).

import { unavailable } from '@autologger/kernel';
import { createSttClient } from '@autologger/transcripts';
import { env, sttConfigured } from '../env.ts';

export {
  SttServiceError as SttError,
  scrubSecrets,
  sttPollDelayMs,
  sttRetryable,
} from '@autologger/transcripts';

/** Ops that pick the stt engine: fail with `unavailable` when this server has no stt service. */
export function requireStt(): void {
  if (!sttConfigured)
    throw unavailable(
      'The stt transcription service is not configured on this server (STT_URL and storage). Use transcriptionEngine "deepgram".',
    );
}

const client = createSttClient(() => env.stt);

/** PUT the team's profile; returns the version the service assigned. */
export const putSttProfile = client.putProfile;
/** Forget a team's profile on the service (team deleted). Missing profiles are fine. */
export const deleteSttProfile = client.deleteProfile;
export const submitSttJob = client.submitJob;
export const getSttJob = client.getJob;
export const cancelSttJob = client.cancelJob;
