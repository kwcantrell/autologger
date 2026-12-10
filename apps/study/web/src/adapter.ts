// Study's adapter for the shared views in @autologger/ui: wouter links, Study's routes, its page
// kind labels, and document citations that open the reader at the quoted passage.

import { STUDY_KIND_LABEL, type StudyKind } from '@autologger/study-server/contract';
import { sessionCitationUrl, type UiAdapter } from '@autologger/ui';
import { Link } from 'wouter';

/** The space a wiki page or document belongs to, set by the space layout before rendering. */
let currentSpace = '';
export function setCurrentSpace(spaceId: string): void {
  currentSpace = spaceId;
}

const enc = encodeURIComponent;

export const studyUi: UiAdapter = {
  Link: Link as UiAdapter['Link'],
  wikiPageHref: (pageId) => `~/s/${enc(currentSpace)}/wiki/${enc(pageId)}`,
  // Recordings are not mounted yet; their citations keep AutoLogger's URL shape.
  sessionHref: (sessionId) => `~/s/${enc(currentSpace)}/recordings/${enc(sessionId)}`,
  sourceCitationHref: (ref) => ref.href ?? sessionCitationUrl(ref),
  docCitationHref: (ref) =>
    `~/s/${enc(currentSpace)}/documents/${enc(ref.docId)}?quote=${enc(ref.exact)}`,
  kindLabel: (kind) => STUDY_KIND_LABEL[kind as StudyKind] ?? kind,
};
