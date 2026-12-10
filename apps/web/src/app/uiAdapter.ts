// AutoLogger's adapter for the shared views in @autologger/ui: wouter links. The default URLs are
// AutoLogger's own routes (/wiki/<pageId>, /sessions/<id>, the contract's citation URLs), and
// AutoLogger has no documents, so document citations stay plain text.

import type { UiAdapter } from '@autologger/ui';
import { Link } from 'wouter';

export const autologgerUi: Partial<UiAdapter> = {
  Link: Link as UiAdapter['Link'],
};
