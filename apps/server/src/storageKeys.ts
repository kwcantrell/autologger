// AutoLogger's bucket layout above the modules: everything of a session under `sessions/<id>/`
// (recordings, peaks, transcript runs), everything of a show under `shows/<id>/` (compilations,
// wiki uploads), the team wiki's uploads under `teams/<id>/`. The media module's keys
// (@autologger/media keys.ts) sit inside these prefixes.

/**
 * Wiki body uploads (wiki.createUpload) are small text files, but agents often draft many pages
 * first and upload them later, so their URLs last longer.
 */
export const WIKI_UPLOAD_URL_TTL_SEC = 2 * 60 * 60;
/** Bytes a wiki body upload may hold: 100000 characters of UTF-8 at worst. */
export const WIKI_UPLOAD_MAX_BYTES = 400_000;
/** The short PUT URL of a wiki body upload: `<PUBLIC_URL>/api/wiki-uploads/<uploadId>` (http/uploads.ts). */
export const WIKI_UPLOAD_ROUTE = '/api/wiki-uploads';

/** Every stored object of a session (audio, peaks) lives under this prefix. */
export function sessionPrefix(sessionId: string): string {
  return `sessions/${sessionId}/`;
}

/**
 * A page body uploaded for wiki.upsert / wiki.patch (wiki.createUpload); removed once used. Show
 * wikis keep them under the show, the team wiki under `teams/<teamId>/`.
 */
export function wikiUploadKeyFor(
  wiki: { showId: string } | { teamId: string },
  uploadId: string,
): string {
  return 'showId' in wiki
    ? `shows/${wiki.showId}/wiki-uploads/${uploadId}.md`
    : `teams/${wiki.teamId}/wiki-uploads/${uploadId}.md`;
}

/** Every stored object of a show itself (compilations, wiki uploads) lives under this prefix. */
export function showPrefix(showId: string): string {
  return `shows/${showId}/`;
}
