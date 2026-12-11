// Study's page kinds and their labels. No zod: the web app imports this without the op schemas.

/** Study's page kinds (apps/study/docs/study-variant.md, "Knowledge additions"). */
export const STUDY_KINDS = [
  'hub',
  'concept',
  'practice',
  'pattern',
  'risk',
  'decision',
  'source',
  'question',
  'skill',
  'agent',
] as const;
export type StudyKind = (typeof STUDY_KINDS)[number];

export const STUDY_KIND_LABEL: Record<StudyKind, string> = {
  hub: 'Hub',
  concept: 'Concept',
  practice: 'Practice',
  pattern: 'Pattern',
  risk: 'Risk',
  decision: 'Decision',
  source: 'Source',
  question: 'Question',
  skill: 'Skill',
  agent: 'Agent',
};
