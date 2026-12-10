// Wiki labels, formatting and the resolver types the wiki views take. Data hooks (which pages
// exist, which sessions a page cites) belong to the variant app, which passes the results in.

import type { WikiKind } from '@autologger/contract';

export const WIKI_KIND_LABEL: Record<WikiKind, string> = {
  person: 'Person',
  topic: 'Topic',
  bit: 'Running bit',
  session: 'Session',
  question: 'Question',
  hub: 'Show hub',
};

export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export interface ResolvedPage {
  id: string;
  title: string;
}

/** `[[Title]]` → the page it links, or null when no page has that title or alias. */
export type WikiResolver = (title: string) => ResolvedPage | null;

/** Title of a cited session: null when there is no such session, undefined while loading. */
export type SessionTitle = (sessionId: string) => string | null | undefined;
