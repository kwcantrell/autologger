// The module's change-log entities, for the variant to register with the kernel
// (`for (const [name, def] of Object.entries(documentChangeEntities)) registerChangeEntity(name, def)`).
// Undo restores a row snapshot through the kernel's generic path: undoing an approval puts the
// document back to proposed; undoing sources.save restores, re-adds or removes each entry.
// Change rows carry the space id in `showId` (the kernel column's AutoLogger name) and the team.

import type { ChangeEntityDef } from '@autologger/kernel';
import { docSources, documents } from './schema.ts';

export const documentChangeEntities: Record<'document' | 'doc_source', ChangeEntityDef> = {
  document: { table: documents },
  doc_source: { table: docSources },
};
