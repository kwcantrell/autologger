// The transcript.* ops. Registered when the variant imports `@autologger/transcripts/ops/transcript`
// (AutoLogger); the definitions are in ../transcriptOps.ts, in this order (the MCP tool order).

import { defineOp } from '@autologger/kernel';
import {
  transcriptEditOp,
  transcriptFindOp,
  transcriptGetOp,
  transcriptImportOp,
  transcriptPromoteOp,
  transcriptReplaceOp,
  transcriptReviewOp,
  transcriptRunsOp,
  transcriptSetActiveRunOp,
  transcriptTextOp,
} from '../transcriptOps.ts';

defineOp(transcriptGetOp);
defineOp(transcriptTextOp);
defineOp(transcriptFindOp);
defineOp(transcriptReplaceOp);
defineOp(transcriptEditOp);
defineOp(transcriptReviewOp);
defineOp(transcriptRunsOp);
defineOp(transcriptSetActiveRunOp);
defineOp(transcriptPromoteOp);
defineOp(transcriptImportOp);
