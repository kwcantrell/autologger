// The stt service's signed job callbacks (STT_CALLBACK_URL): the transcripts module verifies one
// and wakes the worker job polling it (packages/transcripts/src/sttCallback.ts).

import { handleSttCallback, STT_CALLBACK_ROUTE } from '@nrvo/transcripts';
import { Hono } from 'hono';
import { db } from '../db/client.ts';

export const sttCallbackRoutes = new Hono();

sttCallbackRoutes.post(STT_CALLBACK_ROUTE, (c) =>
  handleSttCallback(db, c.req.param('jobId'), c.req.raw),
);
