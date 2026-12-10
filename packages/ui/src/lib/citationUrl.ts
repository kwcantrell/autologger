// AutoLogger's recording-citation URL (/sessions/<id>?t=<sec>&to=<sec>), the same string the
// knowledge contract's citationHref builds. Kept here so the always-loaded provider doesn't pull
// the contract barrel (its op schemas) into an app's entry chunk.

export const sessionCitationUrl = (c: { sessionId: string; startSec: number; endSec?: number }) =>
  `/sessions/${encodeURIComponent(c.sessionId)}?t=${c.startSec}${c.endSec !== undefined ? `&to=${c.endSec}` : ''}`;
