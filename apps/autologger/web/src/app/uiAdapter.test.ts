// AutoLogger's adapter builds the same URLs the contract and the old views did.

import { citationHref } from '@autologger/contract';
import { sessionCitationUrl } from '@autologger/ui';
import { describe, expect, it } from 'vitest';
import { autologgerUi } from './uiAdapter';

describe('autologgerUi', () => {
  it('builds recording citations exactly as the contract does', () => {
    for (const c of [
      { sessionId: 'ses_1', startSec: 0 },
      { sessionId: 'ses_1', startSec: 12.5, endSec: 30 },
      { sessionId: 'a b/c', startSec: 1664, endSec: 1760 },
    ]) {
      expect(sessionCitationUrl(c)).toBe(citationHref(c));
      expect(autologgerUi.sourceCitationHref(c)).toBe(citationHref(c));
    }
  });

  it('keeps a citation written as a URL byte for byte', () => {
    const href = '/sessions/ses_1?to=75&t=60.0';
    expect(autologgerUi.sourceCitationHref({ sessionId: 'ses_1', startSec: 60, href })).toBe(href);
  });

  it('labels AutoLogger kinds and passes unknown kinds through', () => {
    expect(autologgerUi.kindLabel('bit')).toBe('Running bit');
    expect(autologgerUi.kindLabel('concept')).toBe('concept');
    expect(autologgerUi.wikiPageHref('wiki_1')).toBe('/wiki/wiki_1');
    expect(autologgerUi.sessionHref('ses_1')).toBe('/sessions/ses_1');
  });
});
