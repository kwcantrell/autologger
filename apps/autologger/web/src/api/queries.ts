// TanStack Query hooks over the ops registry. One key factory, so live updates (live.ts)
// and mutations write to the same cache entries the screens read.

import type {
  ChangeEntity,
  DashboardQuery,
  FullOpInput,
  Job,
  OpName,
  OpResult,
  Via,
  WikiKind,
  WikiList,
  WikiListItem,
} from '@autologger/contract';
import {
  keepPreviousData,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getCapabilities, RpcError, rpc } from './rpc';
import { journaledFetch } from './session/journal';
import { shareRowsById } from './session/share';
import { fetchShowJobs, type ShowJobs, sameJobs, UNFINISHED } from './showJobs';

export const qk = {
  capabilities: ['capabilities'] as const,
  me: ['me'] as const,
  teams: ['teams'] as const,
  team: (teamId: string) => ['team', teamId] as const,
  shows: ['shows'] as const,
  show: (showId: string) => ['show', showId] as const,
  categories: (showId: string) => ['categories', showId] as const,
  sessionsAll: ['sessions'] as const,
  sessions: (showId: string | undefined) => ['sessions', showId ?? 'all'] as const,
  session: (sessionId: string) => ['session', sessionId] as const,
  events: (sessionId: string) => ['events', sessionId] as const,
  transcript: (sessionId: string) => ['transcript', sessionId] as const,
  /** Unnamed speakers whose voice sounds like an enrolled one (transcript.review). */
  suggestedSpeakersAll: ['suggested-speakers'] as const,
  suggestedSpeakers: (sessionId: string) => ['suggested-speakers', sessionId] as const,
  /** The team's enrolled voices, asked through one of its sessions. */
  voicesAll: ['voices'] as const,
  voices: (sessionId: string) => ['voices', sessionId] as const,
  topics: (sessionId: string) => ['topics', sessionId] as const,
  dashboards: (sessionId: string) => ['dashboards', sessionId] as const,
  dashboardQueryAll: (sessionId: string) => ['dashboard-query', sessionId] as const,
  /** Every live query of one name, so a change refetches only the queries that read it. */
  dashboardQueryNamed: (sessionId: string, name: DashboardQuery['name']) =>
    ['dashboard-query', sessionId, name] as const,
  dashboardQuery: (sessionId: string, query: DashboardQuery) =>
    ['dashboard-query', sessionId, query.name, query] as const,
  media: (sessionId: string) => ['media', sessionId] as const,
  /** `ready`: which segments have peaks, so a new waveform refetches. */
  waveform: (sessionId: string, ready: string) => ['waveform', sessionId, ready] as const,
  jobs: (sessionId: string) => ['jobs', sessionId] as const,
  showJobsAll: ['show-jobs'] as const,
  showJobs: (showId: string) => ['show-jobs', showId] as const,
  changesAll: (sessionId: string) => ['changes', sessionId] as const,
  changes: (sessionId: string, via: Via | 'all') => ['changes', sessionId, via] as const,
  showChangesAll: (showId: string) => ['show-changes', showId] as const,
  showChanges: (showId: string, filter: ShowChangesFilter) =>
    ['show-changes', showId, filter] as const,
  /** A wiki's page lists: key with wikiScopeKey (a show id, or `team:<teamId>`). */
  wikiList: (scopeKey: string) => ['wiki', scopeKey] as const,
  wikiPage: (pageId: string) => ['wiki-page', pageId] as const,
  wikiRevisions: (pageId: string) => ['wiki-revisions', pageId] as const,
  compilations: (showId: string) => ['compilations', showId] as const,
  search: (input: FullOpInput<'search'>) => ['search', input] as const,
  searchPages: (input: FullOpInput<'search'>) => ['search', 'pages', input] as const,
  tokens: ['tokens'] as const,
  companion: ['companion'] as const,
  adminUsers: ['admin-users'] as const,
};

type QOpts<T> = Omit<UseQueryOptions<T, RpcError, T, QueryKey>, 'queryKey' | 'queryFn'>;

/** The full (never compact) result of op N, as the web app asks for it. */
type Out<N extends OpName> = OpResult<N, FullOpInput<N>>;

/** A query bound to one op. */
export function useOpQuery<N extends OpName>(
  key: QueryKey,
  name: N,
  input: FullOpInput<N>,
  opts: QOpts<Out<N>> = {},
) {
  return useQuery<Out<N>, RpcError, Out<N>, QueryKey>({
    queryKey: key,
    queryFn: () => rpc(name, input),
    ...opts,
  });
}

/** A mutation bound to one op; `invalidate` lists keys to refetch after success. */
export function useOpMutation<N extends OpName>(
  name: N,
  opts: {
    invalidate?: (data: Out<N>, input: FullOpInput<N>) => QueryKey[];
    onSuccess?: (data: Out<N>, input: FullOpInput<N>, qc: QueryClient) => void;
  } = {},
) {
  const qc = useQueryClient();
  return useMutation<Out<N>, RpcError, FullOpInput<N>>({
    mutationFn: (input) => rpc(name, input),
    onSuccess: (data, input) => {
      opts.onSuccess?.(data, input, qc);
      for (const key of opts.invalidate?.(data, input) ?? [])
        void qc.invalidateQueries({ queryKey: key });
    },
  });
}

// ── reads ─────────────────────────────────────────────────────────

export const useCapabilities = () =>
  useQuery({ queryKey: qk.capabilities, queryFn: getCapabilities, staleTime: 5 * 60_000 });

/** Signed-in user, or null when signed out (401). */
export function useMe() {
  return useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      try {
        return await rpc('me.get', {});
      } catch (e) {
        if (e instanceof RpcError && e.code === 'unauthenticated') return null;
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

export const useTeams = () => useOpQuery(qk.teams, 'teams.list', {});
export const useTeam = (teamId: string | undefined) =>
  useOpQuery(qk.team(teamId ?? ''), 'teams.get', { teamId: teamId ?? '' }, { enabled: !!teamId });
export const useShows = () => useOpQuery(qk.shows, 'shows.list', {});
export const useShow = (showId: string | undefined) =>
  useOpQuery(qk.show(showId ?? ''), 'shows.get', { showId: showId ?? '' }, { enabled: !!showId });
export const useCategories = (showId: string | undefined) =>
  useOpQuery(
    qk.categories(showId ?? ''),
    'categories.list',
    { showId: showId ?? '' },
    { enabled: !!showId },
  );
export const useSessions = (showId: string | undefined) =>
  useOpQuery(
    qk.sessions(showId),
    'sessions.list',
    { showId, includeArchived: true, limit: 500 },
    { enabled: !!showId },
  );
/**
 * Sessions of several shows (a team wiki page cites any show of its team), from the same cached
 * sessions.list per show as useSessions. `data` is undefined until every list has loaded.
 */
export function useSessionsOf(showIds: string[]) {
  return useQueries({
    queries: showIds.map((showId) => ({
      queryKey: qk.sessions(showId),
      queryFn: () => rpc('sessions.list', { showId, includeArchived: true, limit: 500 }),
    })),
    combine: (results) => ({
      data: results.every((r) => r.data) ? results.flatMap((r) => r.data!) : undefined,
      isError: results.some((r) => r.isError),
    }),
  });
}
/** The session query (sessions.get), for observers that select a slice of it. */
export const sessionQuery = (sessionId: string) => ({
  queryKey: qk.session(sessionId),
  queryFn: () => rpc('sessions.get', { sessionId }),
});
export const useSession = (sessionId: string | undefined) =>
  useOpQuery(
    qk.session(sessionId ?? ''),
    'sessions.get',
    { sessionId: sessionId ?? '' },
    { enabled: !!sessionId },
  );
/**
 * A session list that receives live patches: fetched through the journal so a push landing
 * mid-fetch is replayed onto the response (api/session/journal.ts).
 */
function useSessionList<N extends OpName>(
  key: QueryKey,
  name: N,
  input: FullOpInput<N>,
  opts: QOpts<Out<N>> = {},
) {
  const qc = useQueryClient();
  return useQuery<Out<N>, RpcError, Out<N>, QueryKey>({
    queryKey: key,
    queryFn: ({ signal }) => journaledFetch(qc, key, () => rpc(name, input, signal)),
    // Rows keep their identity by id, so memoized rows skip re-rendering when one is inserted.
    structuralSharing: shareRowsById,
    ...opts,
  });
}

export const useEvents = (sessionId: string) =>
  useSessionList(qk.events(sessionId), 'events.list', { sessionId });
export const useTranscript = (sessionId: string) =>
  useSessionList(qk.transcript(sessionId), 'transcript.get', { sessionId });
export const useSuggestedSpeakers = (sessionId: string, enabled: boolean) =>
  useOpQuery(
    qk.suggestedSpeakers(sessionId),
    'transcript.review',
    { sessionId, kind: 'suggestedSpeakers' },
    { enabled },
  );
export const useVoices = (sessionId: string) =>
  useOpQuery(qk.voices(sessionId), 'transcript.voices', { sessionId });
export const useTopics = (sessionId: string) =>
  useSessionList(qk.topics(sessionId), 'topics.list', { sessionId });
export const useDashboards = (sessionId: string) =>
  useSessionList(qk.dashboards(sessionId), 'dashboards.list', { sessionId });
export const useDashboardQuery = (sessionId: string, query: DashboardQuery | undefined) =>
  useOpQuery(
    qk.dashboardQuery(sessionId, query ?? ({ name: 'summary_stats' } as DashboardQuery)),
    'dashboards.query',
    { sessionId, query: query ?? { name: 'summary_stats' } },
    { enabled: !!query },
  );
export const useMedia = (sessionId: string, enabled = true) =>
  useSessionList(qk.media(sessionId), 'media.list', { sessionId }, { enabled, retry: false });
export const useJobs = (sessionId: string) =>
  useSessionList(qk.jobs(sessionId), 'jobs.list', { sessionId }, { retry: false });

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
};
const isTabVisible = () => !document.hidden;

/**
 * Background jobs of a whole show (playlist imports, transcriptions). `live`: the show socket
 * (liveShow.ts) is open and pushes every job change, so it doesn't poll while idle (only a
 * once-a-minute refresh of queue estimates while jobs are unfinished). Otherwise, while any job is
 * unfinished and the tab is visible it long-polls jobs.list (waitSec) so status changes show up at
 * once, and else it refreshes every minute to notice imports started elsewhere (agents, other
 * tabs); a hidden tab stops polling and catches up once when it is shown again. Session sockets
 * also invalidate it (live.ts).
 */
export function useShowJobs(showId: string | undefined, live = false) {
  const qc = useQueryClient();
  const visible = useSyncExternalStore(subscribeVisibility, isTabVisible, () => true);
  const q = useQuery<ShowJobs, RpcError>({
    queryKey: qk.showJobs(showId ?? ''),
    queryFn: () => fetchShowJobs(showId ?? ''),
    enabled: !!showId,
    // Live: only to refresh queue positions and estimates, which other shows' jobs move.
    refetchInterval: (query) => (!live || query.state.data?.active.length ? 60_000 : false),
    // The visibility effect below does the one catch-up refetch.
    refetchOnWindowFocus: false,
    retry: false,
  });
  const pending = (q.data?.active.length ?? 0) > 0;

  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current && showId && !live)
      void qc.invalidateQueries({ queryKey: qk.showJobs(showId) });
    wasVisible.current = visible;
  }, [visible, showId, live, qc]);

  useEffect(() => {
    if (!showId || !pending || !visible || live) return;
    const abort = new AbortController();
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        abort.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true },
        );
      });
    void (async () => {
      while (!abort.signal.aborted) {
        const started = Date.now();
        let fresh: Job[] | null = null;
        try {
          fresh = await rpc(
            'jobs.list',
            { showId, status: [...UNFINISHED], limit: 500, waitSec: 25 },
            abort.signal,
          );
        } catch {
          if (abort.signal.aborted) return;
          // Offline or a server error: back off instead of spinning.
          await sleep(10_000);
        }
        if (abort.signal.aborted) return;
        const cached = qc.getQueryData<ShowJobs>(qk.showJobs(showId));
        if (!fresh || !cached || !sameJobs(fresh, cached.active))
          await qc.invalidateQueries({ queryKey: qk.showJobs(showId) });
        // Never more than one round trip every 2 s, whatever the server answers.
        const rest = 2_000 - (Date.now() - started);
        if (rest > 0) await sleep(rest);
      }
    })();
    // Unmount, show change, hidden tab, socket open or no more pending jobs: drop the request.
    return () => abort.abort();
  }, [showId, pending, visible, live, qc]);
  return q;
}
export const useChanges = (sessionId: string, via: Via | 'all') =>
  useOpQuery(qk.changes(sessionId, via), 'changes.list', {
    sessionId,
    ...(via === 'all' ? {} : { via }),
    grouped: true,
    limit: 300,
  });
/** The show change log's filters: `sessionId` null lists only show-level changes. */
export interface ShowChangesFilter {
  sessionId?: string | null;
  entity?: ChangeEntity;
  via?: Via | Via[];
  /** One MCP client (Change.clientName). */
  clientName?: string;
  /** Instead of the show's changes: the team wiki's (the show's team). */
  teamId?: string;
}
export const useShowChanges = (showId: string, filter: ShowChangesFilter) =>
  useOpQuery(
    qk.showChanges(showId, filter),
    'changes.list',
    { ...(filter.teamId ? {} : { showId }), ...filter, grouped: true, limit: 300 },
    { placeholderData: keepPreviousData },
  );
/** A wiki: a show's, or its team's shared wiki. */
export type WikiScope =
  | { showId: string; teamId?: undefined }
  | { teamId: string; showId?: undefined };

/** The scope of the wiki holding a page (or of a backlink, change or search hit). */
export const wikiScopeOf = (p: {
  showId: string | null;
  teamId?: string | null;
}): WikiScope | undefined =>
  p.showId ? { showId: p.showId } : p.teamId ? { teamId: p.teamId } : undefined;

/** Query-key part for a wiki scope: the show id, or `team:<teamId>`. */
export const wikiScopeKey = (scope: WikiScope | undefined) =>
  !scope ? '' : scope.showId ? scope.showId : `team:${scope.teamId}`;

/** Every page of a wiki (wiki.list is paged; the screens need all of it for links). */
export async function listAllWikiPages(
  scope: WikiScope,
  kind?: WikiKind,
  linksTo?: string,
  citesSession?: string,
) {
  const out: WikiListItem[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page: WikiList = await rpc('wiki.list', {
      ...(scope.showId ? { showId: scope.showId } : { teamId: scope.teamId }),
      ...(kind ? { kind } : {}),
      ...(linksTo ? { linksTo } : {}),
      ...(citesSession ? { citesSession } : {}),
      limit: 200,
      offset,
    });
    out.push(...page.pages);
    offset = page.nextOffset;
  }
  return out;
}
export const useWikiList = (scope: WikiScope | undefined, kind?: WikiKind) =>
  useQuery<WikiListItem[], RpcError>({
    queryKey: [...qk.wikiList(wikiScopeKey(scope)), kind ?? 'all'],
    queryFn: () => listAllWikiPages(scope!, kind),
    enabled: !!scope,
  });
/**
 * The page lists of several wikis at once (e.g. every show of a team, for links on a team page):
 * `data` is one list per scope in order, undefined until all have loaded.
 */
export function useWikiLists(scopes: WikiScope[]) {
  return useQueries({
    queries: scopes.map((scope) => ({
      queryKey: [...qk.wikiList(wikiScopeKey(scope)), 'all'],
      queryFn: () => listAllWikiPages(scope),
    })),
    combine: (results) => ({
      data: results.every((r) => r.data) ? results.map((r) => r.data!) : undefined,
    }),
  });
}
/**
 * Every page linking to a page (wiki.get lists only the first 50 backlinks), by title, from the
 * given wikis: the page's own, plus for a team page each show of the team (their pages link it).
 */
export const useWikiBacklinks = (scopes: WikiScope[], pageId: string, enabled: boolean) =>
  useQuery<WikiListItem[], RpcError>({
    queryKey: [...qk.wikiList(wikiScopeKey(scopes[0])), 'linksTo', pageId, scopes.length],
    queryFn: async () => {
      const lists = await Promise.all(scopes.map((s) => listAllWikiPages(s, undefined, pageId)));
      const byId = new Map(lists.flat().map((p) => [p.id, p]));
      return [...byId.values()].sort((a, b) => a.title.localeCompare(b.title));
    },
    enabled,
  });
/** Every page citing a session, each with its cited ranges of it (wiki.list citesSession). */
export const useWikiCiting = (showId: string, sessionId: string) =>
  useQuery<WikiListItem[], RpcError>({
    queryKey: [...qk.wikiList(showId), 'citesSession', sessionId],
    queryFn: () => listAllWikiPages({ showId }, undefined, undefined, sessionId),
  });
export const useWikiPage = (pageId: string | undefined) =>
  useOpQuery(
    qk.wikiPage(pageId ?? ''),
    'wiki.get',
    { pageId },
    { enabled: !!pageId, retry: false },
  );
export const useWikiRevisions = (pageId: string | undefined, enabled = true) =>
  useOpQuery(
    qk.wikiRevisions(pageId ?? ''),
    'wiki.revisions',
    { pageId: pageId ?? '' },
    { enabled: !!pageId && enabled },
  );
export const useSearch = (input: FullOpInput<'search'> | null) =>
  useOpQuery(qk.search(input ?? { query: '' }), 'search', input ?? { query: '' }, {
    enabled: !!input && input.query.trim().length >= 2,
    placeholderData: (prev) => prev,
  });
/** Search results a page of `input.limit` at a time; fetchNextPage asks for the next page (offset). */
export const useSearchPages = (input: FullOpInput<'search'> | null) => {
  const base = input ?? { query: '' };
  const pageSize = base.limit ?? 30;
  return useInfiniteQuery({
    queryKey: qk.searchPages(base),
    // One hit more than shown tells whether there is a next page, so a full last page does not
    // cost an extra, empty request.
    queryFn: async ({ pageParam, signal }) => {
      const ask = Math.min(pageSize + 1, 500);
      const hits = await rpc('search', { ...base, limit: ask, offset: pageParam }, signal);
      return {
        hits: hits.slice(0, pageSize),
        more: hits.length > pageSize || (hits.length === ask && ask === pageSize),
      };
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.more ? pages.reduce((n, p) => n + p.hits.length, 0) : undefined,
    enabled: !!input && input.query.trim().length >= 2,
    placeholderData: keepPreviousData,
  });
};
export const useTokens = () => useOpQuery(qk.tokens, 'tokens.list', {});
/** Online state also arrives as a show-socket hint, but only for the active show: other shows'
 * devices are refetched every 20 s while the page is visible. */
export const useCompanionDevices = () =>
  useOpQuery(qk.companion, 'companion.list', {}, { refetchInterval: 20_000 });
export const useAdminUsers = (enabled: boolean) =>
  useOpQuery(qk.adminUsers, 'admin.users', {}, { enabled });

// ── compilations ──────────────────────────────────────────────────

/** Presigned video URLs last about an hour: refresh the list well before they expire. */
const COMPILATION_URL_REFRESH_MS = 40 * 60_000;
/** While one is building, poll as a fallback for the show socket's hints. */
const COMPILATION_BUILDING_POLL_MS = 15_000;

export const useCompilations = (showId: string | undefined) =>
  useOpQuery(
    qk.compilations(showId ?? ''),
    'compilations.list',
    { showId: showId ?? '' },
    {
      enabled: !!showId,
      refetchInterval: (q) =>
        q.state.data?.some((c) => c.status === 'queued' || c.status === 'running')
          ? COMPILATION_BUILDING_POLL_MS
          : COMPILATION_URL_REFRESH_MS,
    },
  );

export const useDeleteCompilation = (showId: string) =>
  useOpMutation('compilations.delete', { invalidate: () => [qk.compilations(showId)] });
/** Build a failed compilation again (a new compile job), or with buildLocally switch it to a local
 * build (its waiting job cancelled): its card and the show's jobs refresh. */
export const useRetryCompilation = () =>
  useOpMutation('compilations.retry', {
    invalidate: (c) => [qk.compilations(c.showId), qk.showJobsAll],
  });
