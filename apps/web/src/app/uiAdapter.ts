// AutoLogger's adapter for the shared views in @autologger/ui (mounted once by App through
// UiRoot): wouter links, this app's routes and its wiki kind labels. AutoLogger has no documents,
// so docCitationHref is left out and document citations stay plain text.

import { sessionCitationUrl, type UiAdapter } from '@autologger/ui';
import { Link } from 'wouter';
import { wikiKindLabel } from '@/lib/wikiKinds';

export const autologgerUi: UiAdapter = {
  Link: Link as UiAdapter['Link'],
  wikiPageHref: (pageId) => `/wiki/${encodeURIComponent(pageId)}`,
  sessionHref: (sessionId) => `/sessions/${encodeURIComponent(sessionId)}`,
  // A citation written as a URL keeps it byte for byte; short forms (@1664-1760) are built.
  sourceCitationHref: (ref) => ref.href ?? sessionCitationUrl(ref),
  kindLabel: wikiKindLabel,
};
