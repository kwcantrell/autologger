// URL handling: normalizing a document's URL (one row per page), matching hosts against the
// allowlist's domains, and arXiv's URL shapes.

import { badRequest } from '@autologger/kernel';

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src)$/i;

/** One canonical spelling of a document URL: http(s), no fragment, no tracking parameters. */
export function normalizeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest(`Not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw badRequest('Only http(s) URLs can be added.');
  if (url.username || url.password) throw badRequest('URLs with credentials are refused.');
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  for (const key of [...url.searchParams.keys()])
    if (TRACKING.test(key)) url.searchParams.delete(key);
  if (url.pathname !== '/' && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}

/** A domain as stored in the allowlist: lowercase, no scheme, path, port or leading "www.". */
export function normalizeDomain(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/:?#].*$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s))
    throw badRequest(`Not a domain name: ${raw}`);
  return s;
}

/** True when `host` is `domain` or one of its subdomains. */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === domain || h.endsWith(`.${domain}`);
}

export const hostOf = (url: string): string => new URL(url).hostname.toLowerCase();

const ARXIV_ID =
  /^\/(?:abs|pdf|html)\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(v\d+)?(?:\.pdf)?\/?$/;

/** The arXiv id (with version, if given) of an arxiv.org abs/pdf/html URL; null otherwise. */
export function arxivId(url: string): string | null {
  const u = new URL(url);
  if (!hostMatches(u.hostname, 'arxiv.org')) return null;
  const m = ARXIV_ID.exec(u.pathname);
  return m ? `${m[1]}${m[2] ?? ''}` : null;
}

/** What to fetch for an arXiv paper, best first: its HTML version, then the PDF. */
export const arxivCandidates = (id: string): string[] => [
  `https://arxiv.org/html/${id}`,
  `https://arxiv.org/pdf/${id}`,
];

/** The arXiv API query URL of a search (`arxiv_query` sources), newest first. */
export const arxivQueryUrl = (query: string, max = 25): string =>
  `https://export.arxiv.org/api/query?${new URLSearchParams({
    search_query: query,
    sortBy: 'submittedDate',
    sortOrder: 'descending',
    max_results: String(max),
  })}`;
