// Formatting and the resolver types the wiki views take. Data (which pages exist, which sessions
// and documents a page cites) belongs to the variant app, which passes resolvers in as props;
// kind labels come from the adapter (useUi().kindLabel).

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

/** Title of a cited document: null when there is no such document, undefined while loading. */
export type DocTitle = (docId: string) => string | null | undefined;
