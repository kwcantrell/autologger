// Where a skill or agent page stands with its approval, from wiki.lint's `study.skills` entry and
// the revision on screen. The server raises a `versions` issue when a claim or source the page
// cites changed after its last approval: the page is then still at the approved revision but
// needs approving again (wiki.approve accepts the same revision twice), so "approved revision ===
// current revision" alone is not enough.

export type ApprovalState =
  | { state: 'never' }
  | { state: 'current'; revision: number }
  | { state: 'edited'; approvedRevision: number }
  | { state: 'recheck'; approvedRevision: number; reasons: string[] };

interface SkillApprovalInfo {
  approvedRevision: number | null;
  issues: { gate: string; message: string }[];
}

export function approvalState(skill: SkillApprovalInfo, pageRevision: number): ApprovalState {
  if (skill.approvedRevision === null) return { state: 'never' };
  if (skill.approvedRevision !== pageRevision)
    return { state: 'edited', approvedRevision: skill.approvedRevision };
  const reasons = skill.issues.filter((i) => i.gate === 'versions').map((i) => i.message);
  if (reasons.length)
    return { state: 'recheck', approvedRevision: skill.approvedRevision, reasons };
  return { state: 'current', revision: pageRevision };
}
