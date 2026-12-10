// AutoLogger's wiki page kinds, as people read them.

import type { WikiKind } from '@autologger/contract';

export const WIKI_KIND_LABEL: Record<WikiKind, string> = {
  person: 'Person',
  topic: 'Topic',
  bit: 'Running bit',
  session: 'Session',
  question: 'Question',
  hub: 'Show hub',
};

export const wikiKindLabel = (kind: string) => WIKI_KIND_LABEL[kind as WikiKind] ?? kind;
