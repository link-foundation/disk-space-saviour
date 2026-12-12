/**
 * `dss view` (#77): demo mode, report loading, argument handling, and the
 * loopback-only viewer server (embedding, handoff reuse, ephemeral fallback).
 */

import { describe, it, expect } from 'test-anywhere';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL } from 'node:url';

import { runCli } from '../src/cli.js';
import { openBrowser, serveReport } from '../src/view.js';
import { SAMPLE_REPORT } from '../src/viewer/sample-report.js';
import { tempRoot, removeRoot } from './helpers/fixtures.js';
import { fakeApi, fakeIo } from './helpers/doubles.js';

const REPORT = { schema: 1, tool: 'disk-space-saviour', items: [] };

async function runView(argv, { io = fakeIo(), api = fakeApi() } = {}) {
  const code = await runCli(argv, { io, api });
  const view = api.calls.find(([name]) => name === 'view');
  return { code, io, api, view };
}

async function withServer(report, options, run) {
  const result = await serveReport(report, options);
  try {
    return await run(result);
  } finally {
    await result.close();
  }
}

describe('dss view arguments', () => {
  it('serves the demo report when no path is given', async () => {
    const { code, view } = await runView(['view', '--no-open']);
    expect(code).toBe(0);
    expect(view[1].options.demo).toBe(true);
    expect(view[1].report).toEqual(SAMPLE_REPORT);
    expect(view[1].options.noOpen).toBe(true);
  });

  it('loads a report given as a positional path', async () => {
    const root = tempRoot('dss-view-');
    try {
      const file = join(root, 'report.json');
      writeFileSync(file, JSON.stringify(REPORT));
      const { code, view } = await runView(['view', file, '--no-open']);
      expect(code).toBe(0);
      expect(view[1].options.demo).toBe(false);
      expect(view[1].report).toEqual(REPORT);
    } finally {
      removeRoot(root);
    }
  });

  it('accepts --report and --from as the report path', async () => {
    const root = tempRoot('dss-view-');
    try {
      const file = join(root, 'report.json');
      writeFileSync(file, JSON.stringify(REPORT));
      const viaFlag = await runView(['view', '--report', file, '--no-open']);
      expect(viaFlag.view[1].report).toEqual(REPORT);
      const viaFrom = await runView(['view', '--from', file, '--no-open']);
      expect(viaFrom.view[1].report).toEqual(REPORT);
    } finally {
      removeRoot(root);
    }
  });

  it('unwraps an audit envelope containing the report', async () => {
    const root = tempRoot('dss-view-');
    try {
      const file = join(root, 'audit.json');
      writeFileSync(file, JSON.stringify({ report: REPORT }));
      const { code, view } = await runView(['view', file, '--no-open']);
      expect(code).toBe(0);
      expect(view[1].report).toEqual(REPORT);
    } finally {
      removeRoot(root);
    }
  });

  it('rejects a file that is not a dss report', async () => {
    const root = tempRoot('dss-view-');
    try {
      const file = join(root, 'notes.json');
      writeFileSync(file, JSON.stringify({ hello: 'world' }));
      const { code, io } = await runView(['view', file, '--no-open']);
      expect(code).toBe(2);
      expect(io.err.join('\n')).toContain('not a dss report');
    } finally {
      removeRoot(root);
    }
  });

  it('fails when the report path does not exist', async () => {
    const { code, io } = await runView(['view', '/nonexistent/report.json']);
    expect(code).toBe(1);
    expect(io.err.join('\n')).toContain('dss:');
  });
});

describe('viewer server', () => {
  it('serves the viewer, the report and a ping marker on loopback', async () => {
    await withServer(
      REPORT,
      { port: 0, noOpen: true, io: fakeIo() },
      async (result) => {
        expect(result.url).toContain('http://127.0.0.1:');
        const page = await (await fetch(result.url)).text();
        expect(page).toContain('disk-space-saviour');
        const served = await (await fetch(`${result.url}report.json`)).json();
        expect(served.report).toEqual(REPORT);
        expect(served.demo).toBe(false);
        const ping = await (await fetch(`${result.url}ping`)).json();
        expect(ping.viewer).toBe('disk-space-saviour-viewer');
        const missing = await fetch(`${result.url}secret.txt`);
        expect(missing.status).toBe(404);
      }
    );
  });

  it('embeds the report in the served page', async () => {
    await withServer(
      REPORT,
      { port: 0, noOpen: true, io: fakeIo() },
      async (result) => {
        const page = await (await fetch(result.url)).text();
        expect(page).toContain('"tool":"disk-space-saviour"');
        expect(page).toContain('id="initial-state"');
      }
    );
  });

  it('marks the demo report when serving the sample', async () => {
    await withServer(
      SAMPLE_REPORT,
      { port: 0, demo: true, noOpen: true, io: fakeIo() },
      async (result) => {
        const served = await (await fetch(`${result.url}report.json`)).json();
        expect(served.demo).toBe(true);
        expect(served.report.items.length > 0).toBe(true);
      }
    );
  });

  it('prints the URL and opens the browser unless --no-open', async () => {
    const io = fakeIo();
    const opened = [];
    await withServer(
      REPORT,
      { port: 0, io, open: (url) => opened.push(url) },
      async (result) => {
        expect(io.out.join('\n')).toContain('served at');
        expect(opened).toEqual([result.url]);
      }
    );
    const quiet = fakeIo();
    await withServer(REPORT, { port: 0, noOpen: true, io: quiet }, async () => {
      expect(opened.length).toBe(1);
    });
  });

  it('hands the report off to a viewer already running', async () => {
    await withServer(
      REPORT,
      { port: 0, noOpen: true, io: fakeIo() },
      async (first) => {
        const port = Number(new URL(first.url).port);
        const next = {
          schema: 1,
          tool: 'disk-space-saviour',
          items: [{ id: 'x' }],
        };
        const result = await serveReport(next, {
          port,
          noOpen: true,
          io: fakeIo(),
        });
        expect(result.reused).toBe(true);
        expect(result.url).toBe(first.url);
        const served = await (await fetch(`${first.url}report.json`)).json();
        expect(served.report).toEqual(next);
        await result.close();
      }
    );
  });

  it('refuses a handoff that is not a report', async () => {
    await withServer(
      REPORT,
      { port: 0, noOpen: true, io: fakeIo() },
      async (first) => {
        const response = await fetch(`${first.url}handoff`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ hello: 'world' }),
        });
        expect(response.status).toBe(400);
      }
    );
  });

  it('falls back to an ephemeral port when the fixed port is not a viewer', async () => {
    const blocker = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const port = await new Promise((resolve) => {
      blocker.listen(0, '127.0.0.1', () => resolve(blocker.address().port));
    });
    try {
      const result = await serveReport(REPORT, {
        port,
        noOpen: true,
        io: fakeIo(),
      });
      expect(result.reused).toBe(false);
      expect(result.url).not.toBe(`http://127.0.0.1:${port}/`);
      const served = await (await fetch(`${result.url}report.json`)).json();
      expect(served.report).toEqual(REPORT);
      await result.close();
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('stops serving after close', async () => {
    const result = await serveReport(REPORT, {
      port: 0,
      noOpen: true,
      io: fakeIo(),
    });
    await result.close();
    let failed = false;
    try {
      await fetch(result.url);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});

describe('browser opening', () => {
  it('spawns the platform browser command with the url', () => {
    const calls = [];
    const fakeSpawn = (command, args) => {
      calls.push([command, args]);
      return { unref: () => {} };
    };
    openBrowser('http://127.0.0.1:4873/', fakeSpawn);
    expect(calls.length).toBe(1);
    expect(calls[0][1].at(-1)).toBe('http://127.0.0.1:4873/');
  });
});
