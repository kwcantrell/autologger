// Where a skill or agent page stands with its approval, from wiki.lint's `study.skills` entry and
// the revision on screen. Two kinds of `versions` issue: one approving clears (a claim or source the
// page cites changed after its last approval — the page is still at the approved revision but
// needs approving again; wiki.approve accepts the same revision twice) and ones it cannot clear,
// which the server lists in `blockers` too (no ## Versions; a cited claim cites a withdrawn
// document — re-source the claim first). Only the first kind is a re-check; so "approved revision
// === current revision" alone is not enough, and neither is "has a versions issue".

export type ApprovalState =
  | { state: 'never' }
  | { state: 'current'; revision: number }
  | { state: 'edited'; approvedRevision: number }
  | { state: 'recheck'; approvedRevision: number; reasons: string[] };

interface SkillApprovalInfo {
  approvedRevision: number | null;
  issues: { gate: string; message: string }[];
  /** The issues approving cannot clear (wiki.lint `blockers`). */
  blockers?: { gate: string; message: string }[];
}

export function approvalState(skill: SkillApprovalInfo, pageRevision: number): ApprovalState {
  if (skill.approvedRevision === null) return { state: 'never' };
  if (skill.approvedRevision !== pageRevision)
    return { state: 'edited', approvedRevision: skill.approvedRevision };
  const blocking = new Set((skill.blockers ?? []).map((i) => `${i.gate}\u0000${i.message}`));
  const reasons = skill.issues
    .filter((i) => i.gate === 'versions' && !blocking.has(`${i.gate}\u0000${i.message}`))
    .map((i) => i.message);
  if (reasons.length)
    return { state: 'recheck', approvedRevision: skill.approvedRevision, reasons };
  return { state: 'current', revision: pageRevision };
}
