/**
 * `dss view`: serve a scan report to a browser.
 *
 * A loopback-only static server serves the bundled viewer and the report,
 * so report contents never leave the machine. When the fixed port is held
 * by another dss viewer, the report is handed off to it; when the port is
 * held by something else, an ephemeral port is used.
 */

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { URL } from 'node:url';

export const VIEWER_PORT = 4873;
const VIEWER_MARKER = 'disk-space-saviour-viewer';
const HANDOFF_LIMIT_BYTES = 64 * 1024 * 1024;
const INITIAL_STATE_TAG =
  '<script id="initial-state" type="application/json"></script>';

function viewerHtml(state) {
  const html = readFileSync(
    new URL('./viewer/index.html', import.meta.url),
    'utf8'
  );
  // The report is embedded so the page renders without any request; `\u003c`
  // keeps report text from ending the script element early.
  const embedded = JSON.stringify(state).replace(/</g, '\\u003c');
  return html.replace(
    INITIAL_STATE_TAG,
    `<script id="initial-state" type="application/json">${embedded}</script>`
  );
}

function urlFor(port) {
  return `http://127.0.0.1:${port}/`;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function receiveHandoff(req, res, state) {
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size <= HANDOFF_LIMIT_BYTES) {
      chunks.push(chunk);
    }
  });
  req.on('error', () => sendJson(res, 400, { ok: false }));
  req.on('end', () => {
    if (size > HANDOFF_LIMIT_BYTES) {
      sendJson(res, 413, { ok: false });
      return;
    }
    try {
      const incoming = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!incoming.report || !Array.isArray(incoming.report.items)) {
        throw new Error('not a report');
      }
      state.report = incoming.report;
      state.demo = Boolean(incoming.demo);
      sendJson(res, 200, { ok: true });
    } catch {
      sendJson(res, 400, { ok: false });
    }
  });
}

/**
 * Serves the viewer page, the current report, a ping marker and the report
 * handoff endpoint. Unknown paths get 404; nothing else is reachable.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{ report: object, demo: boolean }} state
 */
function route(req, res, state) {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (
    req.method === 'GET' &&
    (pathname === '/' || pathname === '/index.html')
  ) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(viewerHtml(state));
    return;
  }
  if (req.method === 'GET' && pathname === '/report.json') {
    sendJson(res, 200, state);
    return;
  }
  if (req.method === 'GET' && pathname === '/ping') {
    sendJson(res, 200, { viewer: VIEWER_MARKER });
    return;
  }
  if (req.method === 'POST' && pathname === '/handoff') {
    receiveHandoff(req, res, state);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
}

async function isExistingViewer(port, fetchImpl) {
  try {
    const response = await fetchImpl(`${urlFor(port)}ping`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return false;
    }
    const body = await response.json();
    return body.viewer === VIEWER_MARKER;
  } catch {
    return false;
  }
}

async function handoff(port, state, fetchImpl) {
  const response = await fetchImpl(`${urlFor(port)}handoff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(state),
  });
  if (!response.ok) {
    throw new Error(
      `the open viewer refused the report (HTTP ${response.status})`
    );
  }
}

/**
 * Opens `url` in the default browser without waiting for it.
 * @param {string} url
 * @param {(command: string, args: string[], options: object) => { unref: () => void }} [spawnFn]
 */
export function openBrowser(url, spawnFn = spawn) {
  const options = { detached: true, stdio: 'ignore' };
  if (process.platform === 'win32') {
    spawnFn('cmd', ['/c', 'start', '', url], options).unref();
    return;
  }
  spawnFn(
    process.platform === 'darwin' ? 'open' : 'xdg-open',
    [url],
    options
  ).unref();
}

/**
 * Binds the server to `port`, handing the report off when another dss
 * viewer already holds it and falling back to an ephemeral port when the
 * holder is something else.
 * @returns {Promise<{ port: number, reused: boolean }>}
 */
async function bindViewer(server, port, state, fetchImpl) {
  try {
    return { port: await listen(server, port), reused: false };
  } catch (error) {
    if (error.code !== 'EADDRINUSE') {
      throw error;
    }
  }
  if (await isExistingViewer(port, fetchImpl)) {
    await handoff(port, state, fetchImpl);
    return { port, reused: true };
  }
  return { port: await listen(server, 0), reused: false };
}

/**
 * Starts the viewer server (or reuses one already running) and reports the
 * URL. `close` stops a server this call started; a reused server belongs to
 * the other process and is left alone.
 * @param {object} report a `dss scan --json` report
 * @param {object} options `{ port, demo, noOpen, io, signal, fetchImpl, open }`
 * @returns {Promise<{ url: string, reused: boolean, demo: boolean, close: () => Promise<void> }>}
 */
export async function serveReport(report, options = {}) {
  const {
    port = VIEWER_PORT,
    demo = false,
    noOpen = false,
    io,
    signal,
    fetchImpl = globalThis.fetch,
    open = openBrowser,
  } = options;
  const state = { report, demo };
  const server = createServer((req, res) => route(req, res, state));
  const bound = await bindViewer(server, port, state, fetchImpl);
  const url = urlFor(bound.port);
  io?.stdout(
    `${demo ? 'Demo report' : 'Report'} served at ${url}${
      bound.reused ? ' (reused the open viewer)' : ''
    }`
  );
  if (!noOpen) {
    open(url);
  }
  if (signal && !bound.reused) {
    signal.addEventListener('abort', () => server.close(), { once: true });
  }
  return {
    url,
    reused: bound.reused,
    demo,
    close: bound.reused
      ? () => Promise.resolve()
      : () =>
          new Promise((resolve) => {
            server.close(resolve);
          }),
  };
}
