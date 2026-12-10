// What a variant app plugs into the shared views: its router link and the URLs and labels its
// routes use. packages/ui never imports a variant's router, RPC client or routes. Views read the
// adapter with useUi(). Data (titles, pages, resolvers) is never here: views take it as props.
//
// Each app wraps its tree once in <UiRoot adapter={…}> (or <UiProvider>) with a FULL adapter
// defined at module scope: an object literal written inline in JSX is a new object on every
// render, which defeats the provider's memo and re-renders every view. A nested UiProvider
// overrides members of its parent's adapter. Without any provider (tests, mocks) the views fall
// back to plain <a> links and AutoLogger's URLs, and development builds warn once.

import {
  type AnchorHTMLAttributes,
  type ComponentType,
  createContext,
  forwardRef,
  type ReactNode,
  useContext,
  useMemo,
} from 'react';
import { sessionCitationUrl } from './lib/citationUrl';

export type UiLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  'data-slot'?: string;
};

/** A recording citation: seconds from the start of a session (the `source` citation kind). */
export interface SourceRef {
  sessionId: string;
  startSec: number;
  endSec?: number;
  /**
   * The URL as written in the page body, when the citation was written as one
   * (`[label](/sessions/<id>?t=…&to=…)`). A variant whose routes match it may return it unchanged.
   */
  href?: string;
}

/** A document citation: a TextQuoteSelector on a document (the `doc` citation kind). */
export interface DocRef {
  docId: string;
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface UiAdapter {
  /** The variant's in-app link: renders an <a href> and navigates without a reload. */
  Link: ComponentType<UiLinkProps>;
  /** In-app URL of a wiki page. */
  wikiPageHref: (pageId: string) => string;
  /** In-app URL of a session (the "Open session" link on a recap). */
  sessionHref: (sessionId: string) => string;
  /**
   * URL a recording citation opens. A variant without recording pages returns null: the citation
   * then renders as a chip that is not a link.
   */
  sourceCitationHref: (ref: SourceRef) => string | null;
  /**
   * URL a document citation opens. Variants without documents leave it out: `@doc:` citations
   * then render as the plain text they are today (not a link).
   */
  docCitationHref?: (ref: DocRef) => string;
  /** Label of a wiki page kind ("Running bit"); the variant owns its kinds. */
  kindLabel: (kind: string) => string;
}

const PlainLink = forwardRef<HTMLAnchorElement, UiLinkProps>(function PlainLink(props, ref) {
  return <a ref={ref} {...props} />;
});

/** Used without a provider (tests, mocks): plain links, AutoLogger's URLs, kinds as written. */
export const defaultUiAdapter: UiAdapter = {
  Link: PlainLink,
  wikiPageHref: (pageId) => `/wiki/${encodeURIComponent(pageId)}`,
  sessionHref: (sessionId) => `/sessions/${encodeURIComponent(sessionId)}`,
  sourceCitationHref: (ref) => ref.href ?? sessionCitationUrl(ref),
  kindLabel: (kind) => kind,
};

const UiContext = createContext<UiAdapter | null>(null);

/** Provide (or, nested, override part of) the adapter for the views below. */
export function UiProvider({
  adapter,
  children,
}: {
  adapter: Partial<UiAdapter>;
  children: ReactNode;
}) {
  const parent = useContext(UiContext);
  const value = useMemo(() => ({ ...(parent ?? defaultUiAdapter), ...adapter }), [parent, adapter]);
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

let warned = false;

export function useUi(): UiAdapter {
  const ui = useContext(UiContext);
  if (ui) return ui;
  if (import.meta.env?.DEV && !warned) {
    warned = true;
    console.warn(
      '@autologger/ui: a view rendered without UiProvider, so links are plain <a> and URLs are the defaults. Wrap the app in <UiRoot adapter={…}>.',
    );
  }
  return defaultUiAdapter;
}
