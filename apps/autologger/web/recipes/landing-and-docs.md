# Landing page and docs (apps/autologger/web)

Read this when you change a component the landing page reuses, a landing mock, or anything a
user-facing docs page describes.

## Landing page (`src/routes/landing/`)

The public landing page shows mocks of the real UI, mostly rendered with the app's own
presentational components:

- the log button and feed, transcript, topic and change-log rows: `session/LogButton.tsx`,
  `session/tabs/EventRow.tsx`, `TopicRow.tsx`, `ChangeRow.tsx`, `@nrvo/ui/feed` (`FeedTable`)
  and `@nrvo/ui/transcript` (`SegmentRow`);
- dashboard widget parts (`session/dashboards/WidgetParts.tsx`);
- the wiki page header, backlinks and `WikiMarkdown` from `@nrvo/ui/wiki`;
- `routes/compilations/CompilationCard.tsx`, `routes/PlaylistResult.tsx`,
  `session/tabs/ExportOptions.tsx` and ConnectCard's `session/tabs/CopyRow.tsx`.

Keep these presentational (props in, markup out; callbacks instead of queries or context) so the
landing page can keep rendering them. `routes/landing/sharedPieces.test.tsx` checks that they
render from props alone (no query client, workspace context or socket).

Still static, each naming the component it imitates in a comment: the hero transport, clock and
waveform, and the Stream Deck page. Change their real look and you update the mock by hand.

- The hero mock is `landing/heroMock.tsx`. The feature mocks in `landing/mocks.tsx` and
  `landing/wikiMocks.tsx` (the only ones that pull in react-markdown) load lazily near the
  viewport, behind placeholders whose heights are set per mock in `LandingPage.tsx`
  (`LazyMock height=…`).
- Changed a mock's size: re-measure it at 390, 800, 1024 and 1440 px, plus 1116 px (the
  `min-[69.75rem]` step) for the Logging, Transcript, Topics and Compilations mocks, and update
  those heights.
- Either way, check the landing page signed out at 1440 and 390 px.

## Docs (`apps/autologger/docs/` and `docs/`, served at `/docs`)

- `apps/autologger/docs/guide/<slug>.md` (users), `apps/autologger/docs/agents/<slug>.md` (agents
  and MCP), `apps/autologger/docs/developers/<slug>.md` (AutoLogger developers) and the root
  `docs/developers/<slug>.md` (platform developers). Front matter: `title`, `section` (= folder),
  `order`, `description`. Files without front matter aren't published; bad front matter fails the
  web build (the `virtual:docs` plugin in `apps/autologger/web/vite.config.ts`).
- Link pages as `/docs/<section>/<slug>`; anchors keep hyphens.
- Renamed a label, added a setting or changed a flow: update the matching
  `apps/autologger/docs/guide/` page in the same PR. Renaming a slug also means updating `DOC_PAGES`
  in `src/lib/docsLinks.ts`.
- The docs pages reuse the landing header and footer (`routes/landing/chrome.tsx`).

## Verify

```sh
npm test -w @autologger/web      # includes routes/landing/sharedPieces.test.tsx
npm run build -w @autologger/web # fails on bad docs front matter
node_modules/.bin/biome check <changed files>
```

Study's web app has no landing page or docs site; its suite (`npm test -w @nrvo/study-web`) runs
only when a shared `packages/ui` piece changed too. Report the landing sizes you re-measured and
the docs pages you updated.
