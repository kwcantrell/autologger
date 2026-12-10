// Types for checking this package on its own (`tsc -p packages/knowledge`): the kernel's Register
// as if the knowledge module were the whole variant. Nothing imports this file, so a variant's
// program (which augments Register with every module's ops) never sees it.

import type {
  KnowledgeCompactOpOutputs,
  KnowledgeOpOutputs,
  knowledgeOpInputs,
} from './contract/ops.ts';

declare module '@autologger/kernel' {
  interface Register {
    inputs: typeof knowledgeOpInputs;
    outputs: KnowledgeOpOutputs;
    compactOutputs: KnowledgeCompactOpOutputs;
  }
  interface Names {
    changeEntity: 'wiki_page';
  }
}
