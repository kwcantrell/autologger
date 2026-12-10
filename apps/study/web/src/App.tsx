// Study's web app: sign-in, your spaces, and per space its home, wiki, sources, documents, skills
// and exports. Built from @autologger/ui's primitives and wiki views with Study's adapter.

import { STUDY_KINDS } from '@autologger/study-server/contract';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  UiRoot,
} from '@autologger/ui';
import { BookOpen } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link, Redirect, Route, Switch, useParams } from 'wouter';
import { setCurrentSpace, studyUi } from './adapter.ts';
import { errorMessage, RpcError, useCapabilities, useOp, useWrite } from './api.ts';
import { ConsentScreen } from './ConsentScreen.tsx';
import {
  DocumentReader,
  DocumentsScreen,
  ExportsScreen,
  SkillsScreen,
  SourcesScreen,
  SpaceHome,
  TokensScreen,
  WikiList,
  WikiPageScreen,
} from './screens.tsx';

export function App() {
  return (
    <UiRoot adapter={studyUi}>
      <Gate>
        <Switch>
          <Route path="/" component={SpacesScreen} />
          <Route path="/tokens" component={TokensScreen} />
          <Route path="/oauth/consent" component={ConsentScreen} />
          <Route path="/s/:spaceId" nest>
            <SpaceLayout />
          </Route>
          <Route>
            <Redirect to="/" />
          </Route>
        </Switch>
      </Gate>
    </UiRoot>
  );
}

/** Shows the sign-in screen until the session cookie names an active account. */
function Gate({ children }: { children: ReactNode }) {
  const me = useOp('me.get', {}, { retry: false });
  if (me.isPending) return <Shell>{null}</Shell>;
  if (me.error instanceof RpcError && me.error.code === 'unauthenticated') return <SignIn />;
  if (me.error)
    return (
      <Shell>
        <p className="text-si-muted">{errorMessage(me.error)}</p>
      </Shell>
    );
  if (me.data.user.status === 'pending')
    return (
      <Shell>
        <p className="text-si-muted">Your account is waiting for an administrator to approve it.</p>
      </Shell>
    );
  return <Shell user={me.data.user.name}>{children}</Shell>;
}

function Shell({ user, children }: { user?: string; children: ReactNode }) {
  const signOut = async () => {
    await fetch('/auth/logout', { method: 'POST' });
    location.href = '/';
  };
  return (
    <div className="min-h-dvh bg-si-bg text-si-fg">
      <header className="sticky top-0 z-10 border-b border-si-line bg-si-panel/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-wide">
            <BookOpen className="size-5 text-primary" aria-hidden />
            <span>Study</span>
          </Link>
          <span className="hidden text-sm text-si-muted sm:inline">
            Research wikis from trusted sources, shipped as Claude skills
          </span>
          {user && (
            <nav className="ml-auto flex items-center gap-2 text-sm">
              <Link href="/tokens" className="text-si-muted hover:text-si-fg">
                Connect an agent
              </Link>
              <span className="hidden text-si-muted sm:inline">{user}</span>
              <Button size="sm" variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </nav>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}

function SignIn() {
  const caps = useCapabilities();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const devLogin = async (e: FormEvent) => {
    e.preventDefault();
    const r = await fetch('/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (r.ok) location.reload();
    else
      setError(
        ((await r.json()) as { error?: { message?: string } }).error?.message ?? 'Sign-in failed.',
      );
  };
  return (
    <Shell>
      <Card className="mx-auto mt-10 max-w-md">
        <CardHeader>
          <CardTitle>Sign in to Study</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-si-muted">
            Build a cited research wiki from sources you trust, and turn it into Claude Code skills
            and agents.
          </p>
          {caps.data?.googleAuth && (
            <Button
              render={
                <a
                  href={`/auth/google/start?return=${encodeURIComponent(location.pathname + location.search)}`}
                >
                  Continue with Google
                </a>
              }
            />
          )}
          {caps.data?.devLogin && (
            <form onSubmit={devLogin} className="flex flex-col gap-2">
              <label htmlFor="dev-email" className="text-sm">
                Dev sign-in (local only)
              </label>
              <Input
                id="dev-email"
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button type="submit">Sign in</Button>
              {error && <p className="text-sm text-destructive">{error}</p>}
            </form>
          )}
          {caps.data && !caps.data.googleAuth && !caps.data.devLogin && (
            <p className="text-sm text-si-muted">
              No sign-in method is configured on this server. Set GOOGLE_CLIENT_ID and
              GOOGLE_CLIENT_SECRET (or DEV_LOGIN=1 for local development).
            </p>
          )}
        </CardContent>
      </Card>
    </Shell>
  );
}

function SpacesScreen() {
  const spaces = useOp('spaces.list', {});
  const create = useWrite('spaces.create');
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate({ name }, { onSuccess: () => setName('') });
  };
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-balance">Your spaces</h1>
        <p className="text-si-muted">
          A space is a research topic or a course: its trusted sources, the documents read from
          them, its wiki and the skills built from it.
        </p>
      </div>
      {spaces.isPending ? (
        <p className="text-si-muted">Loading…</p>
      ) : spaces.data?.length ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {spaces.data.map((s) => (
            <li key={s.id}>
              <Link
                href={`/s/${s.id}`}
                className="block h-full rounded-lg border border-si-line bg-si-panel p-4 hover:border-primary"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{s.name}</span>
                  <Badge variant="outline">{s.code}</Badge>
                </div>
                <p className="mt-1 line-clamp-2 text-sm text-si-muted">
                  {s.description || `${s.topicMap.length} seed topics`}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-si-muted">No spaces yet. Create one below, or run the seed.</p>
      )}
      <form onSubmit={submit} className="flex max-w-xl flex-wrap gap-2">
        <label htmlFor="new-space" className="sr-only">
          New space name
        </label>
        <Input
          id="new-space"
          className="min-w-0 flex-1"
          placeholder="New space, e.g. Distributed systems reading"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" disabled={create.isPending}>
          Create space
        </Button>
      </form>
      {create.error && <p className="text-sm text-destructive">{errorMessage(create.error)}</p>}
    </div>
  );
}

const TABS = [
  ['', 'Home'],
  ['/wiki', 'Wiki'],
  ['/sources', 'Sources'],
  ['/documents', 'Documents'],
  ['/skills', 'Skills'],
  ['/exports', 'Exports'],
] as const;

function SpaceLayout() {
  const { spaceId } = useParams<{ spaceId: string }>();
  setCurrentSpace(spaceId);
  const space = useOp('spaces.get', { spaceId });
  if (space.isPending) return <p className="text-si-muted">Loading…</p>;
  if (space.error) return <p className="text-si-muted">{errorMessage(space.error)}</p>;
  const path = location.pathname.replace(`/s/${spaceId}`, '');
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold text-balance">{space.data.name}</h1>
        <Badge variant="outline">{space.data.code}</Badge>
      </div>
      <nav aria-label="Space" className="-mx-1 flex gap-1 overflow-x-auto border-b border-si-line">
        {TABS.map(([href, label]) => {
          const active = href === '' ? path === '' || path === '/' : path.startsWith(href);
          return (
            <Link
              key={href}
              href={href || '/'}
              aria-current={active ? 'page' : undefined}
              className={`shrink-0 border-b-2 px-3 py-2 text-sm ${active ? 'border-primary text-si-fg' : 'border-transparent text-si-muted hover:text-si-fg'}`}
            >
              {label}
            </Link>
          );
        })}
      </nav>
      <Switch>
        <Route path="/">
          <SpaceHome space={space.data} />
        </Route>
        <Route path="/wiki">
          <WikiList spaceId={spaceId} kinds={STUDY_KINDS} />
        </Route>
        <Route path="/wiki/:pageId">
          {(p) => <WikiPageScreen spaceId={spaceId} pageId={p.pageId} />}
        </Route>
        <Route path="/sources">
          <SourcesScreen space={space.data} />
        </Route>
        <Route path="/documents">
          <DocumentsScreen spaceId={spaceId} />
        </Route>
        <Route path="/documents/:documentId">
          {(p) => <DocumentReader spaceId={spaceId} documentId={p.documentId} />}
        </Route>
        <Route path="/skills">
          <SkillsScreen spaceId={spaceId} />
        </Route>
        <Route path="/exports">
          <ExportsScreen space={space.data} />
        </Route>
      </Switch>
    </div>
  );
}
