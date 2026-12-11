import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { docMetaFromFile, sortDocs } from './src/routes/docs/docsIndex';

const API = process.env.API_URL ?? 'http://localhost:18081';
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** Folders the docs site is built from, relative to the repo root: AutoLogger's own pages and the
 * repository's shared developer pages (contributing, plugins). */
const DOCS_DIRS = ['apps/autologger/docs', 'docs'];

/**
 * `virtual:docs`: the published pages of DOCS_DIRS (files with front matter, see
 * src/routes/docs/docsIndex.ts) in reading order, and one lazy `?raw` loader per page, so each
 * page is its own small chunk and only the metadata ships with the docs route. Bad front matter,
 * or two folders publishing the same URL, fails the build. In dev, adding, removing or editing a
 * docs file reloads the page.
 */
function docsPlugin(): Plugin {
  const ID = 'virtual:docs';
  const RESOLVED = `\0${ID}`;
  const files = (dir: string) =>
    (readdirSync(join(REPO_ROOT, dir), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.split(sep).join('/'))
      .sort();
  const inDocs = (file: string) =>
    DOCS_DIRS.some((d) => !relative(join(REPO_ROOT, d), file).startsWith('..'));
  return {
    name: 'autologger-docs',
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    load(id) {
      if (id !== RESOLVED) return;
      const found = DOCS_DIRS.flatMap((dir) =>
        files(dir).flatMap((f) => {
          const meta = docMetaFromFile(f, readFileSync(join(REPO_ROOT, dir, f), 'utf8'), dir);
          return meta ? [meta] : [];
        }),
      );
      const seen = new Map<string, string>();
      for (const p of found) {
        const other = seen.get(p.path);
        if (other) throw new Error(`${p.file} and ${other} both publish /docs/${p.path}`);
        seen.set(p.path, p.file);
      }
      const pages = sortDocs(found);
      const loaders = pages.map(
        (p) =>
          `${JSON.stringify(p.path)}: () => import(${JSON.stringify(`${join(REPO_ROOT, p.file)}?raw`)})`,
      );
      return `export const pages = ${JSON.stringify(pages)};\nexport const loaders = {\n${loaders.join(',\n')}\n};\n`;
    },
    configureServer(server) {
      for (const dir of DOCS_DIRS) server.watcher.add(join(REPO_ROOT, dir));
      server.watcher.on('all', (_event, file) => {
        if (!file.endsWith('.md') || !inDocs(file)) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: 'full-reload' });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), docsPlugin()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    proxy: {
      '/api': API,
      '/auth': API,
      '/oauth/register': API,
      '/oauth/authorize': API,
      '/oauth/token': API,
      '/oauth/revoke': API,
      '/.well-known': API,
      '/mcp': API,
      '/ws': { target: API, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      output: {
        // React changes far less often than the app: its own chunk stays cached across deploys.
        // Only packages every screen loads belong here, or lazy routes' code would load up front.
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
        },
      },
    },
  },
});
