// What a variant app plugs into the shared views: its router link and the URLs its routes use.
// packages/ui never imports a variant's router, RPC client or routes. Views read the adapter with
// useUi(); without a provider they fall back to plain <a> links and AutoLogger's URLs, so
// renderToString tests and landing-page mocks work unwrapped.

import { citationHref } from '@autologger/contract';
import {
  type AnchorHTMLAttributes,
  type ComponentType,
  createContext,
  forwardRef,
  type ReactNode,
  useContext,
  useMemo,
} from 'react';

export type UiLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  'data-slot'?: string;
};

/** A recording citation: seconds from the start of a session (the `source` citation kind). */
export interface SourceRef {
  sessionId: string;
  startSec: number;
  endSec?: number;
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
  /** URL a recording citation opens. */
  sourceCitationHref: (ref: SourceRef) => string;
  /**
   * URL a document citation opens. Variants without documents leave it out: `@doc:` citations
   * then render as the plain text they are today (not a link).
   */
  docCitationHref?: (ref: DocRef) => string;
  /** Title of a cited document: null when unknown, undefined while loading. */
  docTitle?: (docId: string) => string | null | undefined;
}

const PlainLink = forwardRef<HTMLAnchorElement, UiLinkProps>(function PlainLink(props, ref) {
  return <a ref={ref} {...props} />;
});

export const defaultUiAdapter: UiAdapter = {
  Link: PlainLink,
  wikiPageHref: (pageId) => `/wiki/${encodeURIComponent(pageId)}`,
  sessionHref: (sessionId) => `/sessions/${encodeURIComponent(sessionId)}`,
  sourceCitationHref: (ref) => citationHref(ref),
};

const UiContext = createContext<UiAdapter>(defaultUiAdapter);

/** Provide the variant's adapter; missing members fall back to the defaults. */
export function UiProvider({
  adapter,
  children,
}: {
  adapter: Partial<UiAdapter>;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ ...defaultUiAdapter, ...adapter }), [adapter]);
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export const useUi = () => useContext(UiContext);
