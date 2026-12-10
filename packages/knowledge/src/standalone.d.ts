// Types for checking this package on its own (`tsc -p packages/knowledge`): the kernel's Register
// as if the knowledge module were the whole variant, with the Study extension ops (ops/study.ts)
// registered too. Nothing imports this file, so a variant's program (which augments Register
// with every module's ops) never sees it.

import type {
  KnowledgeCompactOpOutputs,
  KnowledgeOpOutputs,
  knowledgeOpInputs,
  StudyKnowledgeOpOutputs,
  studyKnowledgeOpInputs,
} from './contract/ops.ts';

declare module '@autologger/kernel' {
  interface Register {
    inputs: typeof knowledgeOpInputs & typeof studyKnowledgeOpInputs;
    outputs: KnowledgeOpOutputs & StudyKnowledgeOpOutputs;
    compactOutputs: KnowledgeCompactOpOutputs;
  }
  interface Names {
    changeEntity: 'wiki_page' | 'wiki_gate_result' | 'wiki_approval';
  }
}
