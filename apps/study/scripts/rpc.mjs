#!/usr/bin/env node
// Call one Study op over HTTP as an agent, for headless runs (no MCP client):
//
//   STUDY_URL=http://localhost:5183 STUDY_TOKEN=<token> \
//     node apps/study/scripts/rpc.mjs <op> ['<json input>' | @input.json | -] [--file key=path ...]
//
// <op> is the op name (documents.read) or its MCP tool name (documents_read). The input is a JSON
// object given inline, from a file (@path) or from stdin (-); default {}. `--file key=path` sets
// input[key] to a text file's contents (e.g. --file bodyMd=draft.md), so long Markdown never has
// to be escaped into JSON by hand. Prints the op's result (`data`) as JSON on stdout and exits 0;
// on an error prints {"ok":false,"error":{code,message}} on stderr and exits 1 (2 for bad usage).
//
// A bearer token always gets the MCP surface: the same ops, access and descriptions an agent sees
// over /mcp. The token is read from the environment only and is never printed or written.

import { readFileSync } from 'node:fs';

const USAGE =
  "usage: rpc.mjs <op> ['<json>' | @file.json | -] [--file key=path ...]  (env STUDY_URL, STUDY_TOKEN)";

function fail(code, message, exit = 1) {
  process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  process.exit(exit);
}

function parseArgs(argv) {
  const files = [];
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--file') {
      const spec = argv[++i] ?? '';
      const eq = spec.indexOf('=');
      if (eq < 1) fail('usage', `--file needs key=path. ${USAGE}`, 2);
      files.push([spec.slice(0, eq), spec.slice(eq + 1)]);
    } else if (argv[i] === '-h' || argv[i] === '--help') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    } else rest.push(argv[i]);
  }
  if (rest.length < 1 || rest.length > 2) fail('usage', USAGE, 2);
  return { op: rest[0], inputArg: rest[1], files };
}

/** `documents_read` → `documents.read`; dotted names pass through. */
function opName(raw) {
  if (raw.includes('.')) return raw;
  const i = raw.indexOf('_');
  return i > 0 ? `${raw.slice(0, i)}.${raw.slice(i + 1)}` : raw;
}

function readInput(arg) {
  if (arg === undefined) return {};
  let text = arg;
  try {
    if (arg === '-') text = readFileSync(0, 'utf8');
    else if (arg.startsWith('@')) text = readFileSync(arg.slice(1), 'utf8');
  } catch (e) {
    fail('usage', `cannot read input: ${e.message}`, 2);
  }
  let input;
  try {
    input = JSON.parse(text);
  } catch (e) {
    fail('usage', `input is not JSON: ${e.message}`, 2);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('usage', 'input must be a JSON object', 2);
  return input;
}

function baseUrl() {
  const raw = process.env.STUDY_URL;
  if (!raw) fail('usage', 'set STUDY_URL (e.g. http://localhost:5183)', 2);
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('usage', 'STUDY_URL is not a URL', 2);
  }
  // Never send the token in clear text off this machine.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    fail('usage', 'STUDY_URL must be https (plain http only for localhost)', 2);
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(url, token, op, input) {
  const attempts = 4;
  for (let n = 1; ; n++) {
    let res;
    try {
      res = await fetch(`${url}/api/rpc/${encodeURIComponent(op)}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(Number(process.env.STUDY_TIMEOUT_MS) || 120_000),
      });
    } catch (e) {
      if (n < attempts) {
        await sleep(500 * 2 ** n);
        continue;
      }
      fail('network', `${op}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`);
    }
    if (RETRY_STATUS.has(res.status) && n < attempts) {
      const after = Number(res.headers.get('retry-after'));
      await sleep(after > 0 ? Math.min(after, 30) * 1000 : 500 * 2 ** n);
      continue;
    }
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object')
      fail('bad_response', `${op}: HTTP ${res.status} without a JSON body (is STUDY_URL right?)`);
    if (!body.ok) {
      process.stderr.write(`${JSON.stringify(body)}\n`);
      process.exit(1);
    }
    return body.data;
  }
}

const { op, inputArg, files } = parseArgs(process.argv.slice(2));
const input = readInput(inputArg);
for (const [key, path] of files) {
  try {
    input[key] = readFileSync(path, 'utf8');
  } catch (e) {
    fail('usage', `cannot read --file ${key}: ${e.message}`, 2);
  }
}
const url = baseUrl();
const token = process.env.STUDY_TOKEN;
if (!token) fail('usage', 'set STUDY_TOKEN (a personal access token from Connect an agent)', 2);
const data = await call(url, token, opName(op), input);
process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
