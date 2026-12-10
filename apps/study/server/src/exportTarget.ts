// A space's export target: the rules spaces.update checks and the web form checks the same way.
// No zod: the web app imports this without the op schemas.

/** The plugin's name in .claude-plugin/plugin.json. */
export const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const PLUGIN_NAME_HINT = 'Lowercase letters, digits and dashes.';

/** owner/repo with GitHub's name rules ("." and ".." are not repository names). */
export const EXPORT_REPO_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
export const EXPORT_REPO_HINT = 'Write it as owner/repo (GitHub names).';
export const isExportRepo = (v: string) => EXPORT_REPO_RE.test(v) && !v.includes('..');

/** The plugin's author: a short display name on one line (plugin.json, LICENSE). */
export const AUTHOR_MAX = 100;
export const AUTHOR_RE = /^[^\p{Cc}<>]+$/u;
export const AUTHOR_HINT = `A name on one line, up to ${AUTHOR_MAX} characters, without < or >.`;

/** A GitHub App installation id: digits. */
export const INSTALLATION_ID_RE = /^\d+$/;

/**
 * The plugin name an export uses when the space sets none: the space name as a slug (the
 * knowledge module's slugOf, packages/knowledge/src/study.ts).
 */
export function defaultPluginName(spaceName: string): string {
  return (
    spaceName
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 64) || 'unnamed'
  );
}
