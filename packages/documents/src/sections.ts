// Section paths (pure, dependency-free: extraction's worker thread and anchors both use it).
//
// A section's path is its heading numbering ("2.1"), outline path or page ("p3"). Since
// extractor documents/2 a section longer than MAX_SECTION_CHARS is split into parts: the first
// keeps the path, the next add `~2`, `~3`… ("2.1~2"). Snapshots extracted before keep their
// sections as they were; quote anchors compare base paths, so a quote cited in "2.1" is still in
// the same section when a newer snapshot has it in "2.1~2".

/** Separates a section path from its part number ("2.1~2"). */
export const PART_SEPARATOR = '~';

/** The section a part belongs to: "2.1~3" → "2.1" (a path without a part is itself). */
export const basePath = (path: string): string => {
  const i = path.indexOf(PART_SEPARATOR);
  return i < 0 ? path : path.slice(0, i);
};
