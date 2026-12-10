// Study's adapter for the shared views in @autologger/ui. The module adapter holds what doesn't
// depend on a space (wouter links, kind labels); SpaceLayout nests a UiProvider with the space's
// URLs (useSpaceUi), memoized on the space id: wiki pages, documents and recordings, so a
// recording citation `[label](@rec_…:t-to)` opens the recording at that moment.

import { STUDY_KIND_LABEL, type StudyKind } from '@autologger/study-server/kinds';
import type { DocRef, UiAdapter } from '@autologger/ui';
import { useMemo } from 'react';
import { Link } from 'wouter';

const enc = encodeURIComponent;

/** Outside a space nothing links to wiki pages or documents; these keep the adapter total. */
export const studyUi: UiAdapter = {
  Link: Link as UiAdapter['Link'],
  wikiPageHref: () => '/',
  sessionHref: () => '/',
  // Outside a space there is no recording page to open: plain chips.
  sourceCitationHref: () => null,
  kindLabel: (kind) => STUDY_KIND_LABEL[kind as StudyKind] ?? kind,
};

/** The reader URL for a quote: `quote`, plus `prefix`/`suffix` to pick the right occurrence. */
export function docQuoteHref(spaceId: string, ref: DocRef): string {
  const q = new URLSearchParams({ quote: ref.exact });
  if (ref.prefix) q.set('prefix', ref.prefix);
  if (ref.suffix) q.set('suffix', ref.suffix);
  return `~/s/${enc(spaceId)}/documents/${enc(ref.docId)}?${q}`;
}

/** A space's URLs (absolute, `~/…`, so they work from any nested route). */
export function spaceUi(spaceId: string): Partial<UiAdapter> {
  const base = `~/s/${enc(spaceId)}`;
  return {
    // A claim link resolves to `<page id>#claim-N` (wikiText.withFragments): the fragment is
    // the URL's hash, which the page scrolls to.
    wikiPageHref: (pageId) => {
      const hash = pageId.indexOf('#');
      return hash < 0
        ? `${base}/wiki/${enc(pageId)}`
        : `${base}/wiki/${enc(pageId.slice(0, hash))}#${enc(pageId.slice(hash + 1))}`;
    },
    sessionHref: (recordingId) => `${base}/recordings/${enc(recordingId)}`,
    // A recording citation opens the recording page at the cited moment.
    sourceCitationHref: (ref) =>
      `${base}/recordings/${enc(ref.sessionId)}?t=${ref.startSec}${ref.endSec !== undefined ? `&to=${ref.endSec}` : ''}`,
    docCitationHref: (ref) => docQuoteHref(spaceId, ref),
  };
}

export const useSpaceUi = (spaceId: string) => useMemo(() => spaceUi(spaceId), [spaceId]);
