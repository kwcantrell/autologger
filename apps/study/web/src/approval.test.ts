import { describe, expect, it } from 'vitest';
import { approvalState } from './approval.ts';

const recheck = {
  gate: 'versions',
  message:
    'a cited claim changed after revision 5 was approved (claim-8): re-check and approve again',
};

describe('approvalState', () => {
  it('is never when no revision was approved', () => {
    expect(approvalState({ approvedRevision: null, issues: [] }, 3)).toEqual({ state: 'never' });
  });

  it('is current when the approved revision is on screen and nothing it cites changed', () => {
    expect(approvalState({ approvedRevision: 5, issues: [] }, 5)).toEqual({
      state: 'current',
      revision: 5,
    });
  });

  it('is edited when the page moved past the approved revision', () => {
    expect(approvalState({ approvedRevision: 4, issues: [recheck] }, 5)).toEqual({
      state: 'edited',
      approvedRevision: 4,
    });
  });

  it('needs a re-check when a cited claim or source changed after approval of this revision', () => {
    expect(
      approvalState({ approvedRevision: 5, issues: [{ gate: 'evals', message: 'x' }, recheck] }, 5),
    ).toEqual({ state: 'recheck', approvedRevision: 5, reasons: [recheck.message] });
  });

  it('is no re-check for versions issues approving cannot clear (a withdrawn document)', () => {
    const withdrawn = {
      gate: 'versions',
      message: 'a cited claim (claim-1) cites a document that is no longer approved (X): replace…',
    };
    expect(
      approvalState({ approvedRevision: 5, issues: [withdrawn], blockers: [withdrawn] }, 5),
    ).toEqual({ state: 'current', revision: 5 });
  });
});
