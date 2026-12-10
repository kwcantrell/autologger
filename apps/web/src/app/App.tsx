import { UiRoot } from '@autologger/ui';
import { lazy, Suspense } from 'react';
import { Route, Switch } from 'wouter';
import { GATE_PAGE, LoadingVideo } from '@/components/RouteState';
import { ConsentPage } from '@/routes/ConsentPage';
import { LoginPage } from '@/routes/LoginPage';
import { RootGate } from './RootGate';
import { autologgerUi } from './uiAdapter';

// The documentation is public: it renders for signed-out and signed-in visitors alike, outside
// RootGate, and loads on demand so neither the landing page nor the app carries it.
const DocsRoute = lazy(() =>
  import('@/routes/docs/DocsRoute').then((m) => ({ default: m.DocsRoute })),
);

function Docs() {
  return (
    <Suspense
      fallback={
        <div className={GATE_PAGE} role="status" aria-busy="true" aria-label="Loading">
          <LoadingVideo />
        </div>
      }
    >
      <DocsRoute />
    </Suspense>
  );
}

export function App() {
  return (
    <UiRoot adapter={autologgerUi}>
      <Switch>
        <Route path="/login" component={LoginPage} />
        <Route path="/oauth/consent" component={ConsentPage} />
        <Route path="/docs" component={Docs} />
        <Route path="/docs/*" component={Docs} />
        <Route>
          <RootGate />
        </Route>
      </Switch>
    </UiRoot>
  );
}
