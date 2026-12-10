// A local HTTP fixture server for the documents tests (no internet). Routes are set per test;
// every request is recorded. Hosts like `docs.test` reach it through the tests' fake resolver.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Never answer (timeouts). */
  hang?: boolean;
}

export type Route = (req: http.IncomingMessage) => FixtureResponse;

export interface FixtureServer {
  port: number;
  routes: Map<string, Route>;
  requests: { host: string; path: string; headers: http.IncomingHttpHeaders }[];
  url(host: string, path: string): string;
  close(): Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const routes = new Map<string, Route>();
  const requests: FixtureServer['requests'] = [];
  const server = http.createServer((req, res) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const path = req.url ?? '/';
    requests.push({ host, path, headers: req.headers });
    const route = routes.get(`${host}${path}`) ?? routes.get(path);
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const r = route(req);
    if (r.hang) return;
    res.writeHead(r.status ?? 200, { 'content-type': 'text/html', ...r.headers });
    res.end(r.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    routes,
    requests,
    url: (host, path) => `http://${host}:${port}${path}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A resolver mapping `*.test` hosts to the fixture server and others to fixed answers. */
export const fakeResolver =
  (extra: Record<string, string[]> = {}) =>
  async (host: string): Promise<string[]> =>
    extra[host] ?? (host.endsWith('.test') ? ['127.0.0.1'] : []);

/** Address rule for tests: the loopback fixture server only. */
export const fixtureOnly = (address: string) => address === '127.0.0.1';
