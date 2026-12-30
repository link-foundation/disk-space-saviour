/**
 * `dss gaps` (#74): unrecognised disk usage is collected from the usage
 * walk, classified by cause, redacted before public issue filing, and
 * deduplicated against existing issues. Nothing is posted without
 * `--create-issue`.
 */

import { describe, it, expect } from 'test-anywhere';

import {
  buildGapReport,
  classifyGap,
  collectGaps,
  gapSignature,
  issueBody,
  issueTitle,
  redactPath,
  DEFAULT_GAP_THRESHOLD,
} from '../src/gaps.js';
import { runCli } from '../src/cli.js';
import { reportFromLino } from '../src/lino.js';
import { fakeApi, fakeIo } from './helpers/doubles.js';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

const uncovered = { rule: null, freeable: 0, blockedBytes: 0 };

/**
 * A usage report whose tree holds one covered home (a cache rule inside),
 * two uncovered directories below it, an uncovered system directory and
 * files of both kinds.
 */
function usageFixture() {
  return {
    schema: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    platform: 'linux',
    scan: {
      ageMs: 0,
      limitations: [],
      filters: { minSizeBytes: 0 },
      scope: { roots: [{ status: 'searched', path: '/' }], maxDepth: 6 },
    },
    roots: [
      {
        root: '/',
        path: '/',
        bytes: 50 * GiB,
        tree: {
          path: '/',
          bytes: 50 * GiB,
          dss: uncovered,
          children: [
            {
              path: '/home',
              bytes: 30 * GiB,
              dss: { rule: null, freeable: 5 * MiB, blockedBytes: 0 },
              children: [
                {
                  path: '/home/user/.rustup',
                  bytes: 2 * GiB,
                  dss: uncovered,
                  children: [
                    {
                      path: '/home/user/.rustup/toolchains',
                      bytes: 1200 * MiB,
                      dss: uncovered,
                      children: [],
                    },
                  ],
                },
                {
                  path: '/home/user/Downloads',
                  bytes: 4 * GiB,
                  dss: uncovered,
                  children: [],
                },
              ],
            },
            {
              path: '/var',
              bytes: 10 * GiB,
              dss: uncovered,
              children: [],
            },
          ],
        },
        files: [
          {
            path: '/home/user/big.iso',
            bytes: 8 * GiB,
            dss: { rule: null },
          },
          {
            path: '/var/log/journal',
            bytes: 2 * GiB,
            dss: { rule: 'journal', freeable: 2 * GiB, blockedBytes: 0 },
          },
        ],
      },
    ],
  };
}

describe('classifyGap', () => {
  it('recognises installed software by path markers', () => {
    expect(classifyGap('/home/u/.local/share/JetBrains/Toolbox')).toEqual({
      kind: 'installed-software',
      marker: 'jetbrains-toolbox',
    });
    expect(classifyGap('/home/u/.local/share/Steam/steamapps')).toEqual({
      kind: 'installed-software',
      marker: 'steam',
    });
    expect(classifyGap('/usr/lib/python3.11/site-packages')).toEqual({
      kind: 'installed-software',
      marker: 'python-site-packages',
    });
    expect(classifyGap('/home/u/.rustup/toolchains')).toEqual({
      kind: 'installed-software',
      marker: 'rustup',
    });
    expect(classifyGap('/snap/rustup/1234')).toEqual({
      kind: 'installed-software',
      marker: 'rustup',
    });
    expect(classifyGap('/opt/homebrew/Cellar')).toEqual({
      kind: 'installed-software',
      marker: 'homebrew',
    });
  });

  it('recognises user data and system scope', () => {
    expect(classifyGap('/home/u/Documents')).toEqual({
      kind: 'user-data',
      marker: 'documents',
    });
    expect(classifyGap('/home/u/Downloads')).toEqual({
      kind: 'user-data',
      marker: 'downloads',
    });
    expect(classifyGap('/var/lib/misc')).toEqual({
      kind: 'system',
      marker: 'var',
    });
    expect(classifyGap('/etc')).toEqual({ kind: 'system', marker: 'etc' });
  });

  it('leaves anything else unknown', () => {
    expect(classifyGap('/home/u/mystery.bin')).toEqual({
      kind: 'unknown',
      marker: null,
    });
  });
});

describe('collectGaps', () => {
  it('collects uncovered directories outermost-first, largest first', () => {
    const gaps = collectGaps(usageFixture());
    expect(gaps.map((gap) => gap.path)).toEqual([
      '/var',
      '/home/user/big.iso',
      '/home/user/Downloads',
      '/home/user/.rustup',
    ]);
    expect(gaps.every((gap) => gap.bytes >= DEFAULT_GAP_THRESHOLD)).toBe(true);
  });

  it('descends into directories that hold covered items', () => {
    const gaps = collectGaps(usageFixture());
    // /home holds a covered cache rule, so it is not a gap; the uncovered
    // directories inside it are.
    expect(gaps.some((gap) => gap.path === '/home')).toBe(false);
    expect(gaps.some((gap) => gap.path === '/home/user/.rustup')).toBe(true);
  });

  it('never reports a directory inside another gap', () => {
    const gaps = collectGaps(usageFixture());
    expect(
      gaps.some((gap) => gap.path === '/home/user/.rustup/toolchains')
    ).toBe(false);
    expect(gaps.some((gap) => gap.path === '/home/user/big.iso')).toBe(true);
  });

  it('skips files a rule covers', () => {
    const gaps = collectGaps(usageFixture());
    expect(gaps.some((gap) => gap.path === '/var/log/journal')).toBe(false);
  });

  it('honours a custom threshold', () => {
    const gaps = collectGaps(usageFixture(), { threshold: 5 * GiB });
    expect(gaps.map((gap) => gap.path)).toEqual(['/var', '/home/user/big.iso']);
  });

  it('classifies every gap', () => {
    const gaps = collectGaps(usageFixture());
    const byPath = Object.fromEntries(gaps.map((gap) => [gap.path, gap]));
    expect(byPath['/var'].kind).toBe('system');
    expect(byPath['/home/user/Downloads'].kind).toBe('user-data');
    expect(byPath['/home/user/.rustup'].kind).toBe('installed-software');
    expect(byPath['/home/user/big.iso'].kind).toBe('unknown');
  });
});

describe('buildGapReport', () => {
  it('produces the stable machine schema with totals by kind', () => {
    const report = buildGapReport(usageFixture());
    expect(report.schema).toBe('disk-space-saviour/gaps/1');
    expect(report.platform).toBe('linux');
    expect(report.threshold).toBe(DEFAULT_GAP_THRESHOLD);
    expect(report.totals.count).toBe(4);
    expect(report.totals.bytes).toBe(24 * GiB);
    expect(report.totals.byKind.system).toEqual({ count: 1, bytes: 10 * GiB });
    expect(report.totals.byKind['user-data']).toEqual({
      count: 1,
      bytes: 4 * GiB,
    });
    expect(report.roots).toEqual([{ root: '/', path: '/', bytes: 50 * GiB }]);
  });
});

describe('redaction', () => {
  it('removes home, user and host from a path', () => {
    const identity = { home: '/home/u', user: 'u', host: 'box' };
    expect(redactPath('/home/u/.rustup/toolchains', identity)).toBe(
      '~/.rustup/toolchains'
    );
    expect(redactPath('/home/other/box/file', identity)).toBe(
      '/home/other/<host>/file'
    );
  });

  it('keeps the issue body free of the identity', () => {
    const report = buildGapReport(usageFixture());
    const body = issueBody(report, {
      version: '0.32.0',
      identity: { home: '/home/user', user: 'user', host: 'box' },
    });
    expect(body).not.toContain('/home/user');
    expect(body).toContain('~/.rustup');
    expect(body).toContain('dss version: 0.32.0');
  });
});

describe('issue text', () => {
  it('titles the issue after the largest gap', () => {
    const report = buildGapReport(usageFixture());
    expect(issueTitle(report)).toBe('Unrecognised disk usage: var (10.0 GiB)');
    expect(gapSignature(report)).toBe('var');
  });
});

/** Runner double: answers `gh` calls from a handler, records argv. */
function fakeRunner(handler) {
  const calls = [];
  return {
    calls,
    run: (argv) => {
      calls.push(argv);
      return Promise.resolve(handler(argv));
    },
  };
}

describe('runCli gaps', () => {
  it('prints the gap report as JSON with --json', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const code = await runCli(['gaps', '--json'], { io, api, env: {} });
    expect(code).toBe(0);
    const report = JSON.parse(io.out[0]);
    expect(report.schema).toBe('disk-space-saviour/gaps/1');
    expect(report.totals.count).toBe(4);
  });

  it('prints the gap report in Links Notation by default', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    expect(await runCli(['gaps'], { io, api, env: {} })).toBe(0);
    const report = reportFromLino(io.out[0]);
    expect(report.schema).toBe('disk-space-saviour/gaps/1');
    expect(report.totals.count).toBe(4);
  });

  it('applies --gap-min-size and rejects bad sizes', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    expect(
      await runCli(['gaps', '--json', '--gap-min-size', '5G'], {
        io,
        api,
        env: {},
      })
    ).toBe(0);
    expect(JSON.parse(io.out[0]).totals.count).toBe(2);

    const bad = fakeIo();
    expect(
      await runCli(['gaps', '--gap-min-size', 'soon'], { io: bad, env: {} })
    ).toBe(2);
    expect(bad.err[0]).toContain('--gap-min-size');
  });
});

describe('runCli gaps issue filing', () => {
  it('files a redacted issue only with --create-issue', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const runner = fakeRunner((argv) => {
      if (argv[1] === '--version') {
        return { code: 0, stdout: 'gh version 2.0.0', stderr: '' };
      }
      if (argv[1] === 'issue' && argv[2] === 'list') {
        return { code: 0, stdout: '[]', stderr: '' };
      }
      if (argv[1] === 'issue' && argv[2] === 'create') {
        return { code: 0, stdout: 'https://github.com/issues/1\n', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: 'unexpected call' };
    });
    const code = await runCli(['gaps', '--json', '--create-issue'], {
      io,
      api,
      runner,
      identity: { home: '/home/user', user: 'user', host: 'box' },
      env: {},
    });
    expect(code).toBe(0);
    const created = runner.calls.find(
      (argv) => argv[1] === 'issue' && argv[2] === 'create'
    );
    expect(created).toBeTruthy();
    const body = created[created.indexOf('--body') + 1];
    expect(body).not.toContain('/home/user');
    expect(io.err.join('\n')).toContain(
      'Filed issue: https://github.com/issues/1'
    );
  });

  it('does not post without --create-issue', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const runner = fakeRunner(() => ({ code: 1, stdout: '', stderr: 'no' }));
    expect(await runCli(['gaps', '--json'], { io, api, runner, env: {} })).toBe(
      0
    );
    expect(runner.calls.length).toBe(0);
  });

  it('deduplicates against an existing issue', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const runner = fakeRunner((argv) => {
      if (argv[1] === '--version') {
        return { code: 0, stdout: 'gh version 2.0.0', stderr: '' };
      }
      if (argv[1] === 'issue' && argv[2] === 'list') {
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              number: 42,
              title: 'Unrecognised disk usage: var',
              url: 'https://github.com/issues/42',
            },
          ]),
          stderr: '',
        };
      }
      return { code: 1, stdout: '', stderr: 'must not create' };
    });
    expect(
      await runCli(['gaps', '--json', '--create-issue'], {
        io,
        api,
        runner,
        env: {},
      })
    ).toBe(0);
    expect(runner.calls.some((argv) => argv[2] === 'create')).toBe(false);
    expect(io.err.join('\n')).toContain('https://github.com/issues/42');
  });

  it('previews with --create-issue --dry-run', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const runner = fakeRunner((argv) => {
      if (argv[1] === '--version') {
        return { code: 0, stdout: 'gh version 2.0.0', stderr: '' };
      }
      if (argv[1] === 'issue' && argv[2] === 'list') {
        return { code: 0, stdout: '[]', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: 'must not create' };
    });
    expect(
      await runCli(['gaps', '--json', '--create-issue', '--dry-run'], {
        io,
        api,
        runner,
        env: {},
      })
    ).toBe(0);
    expect(runner.calls.some((argv) => argv[2] === 'create')).toBe(false);
    expect(io.err.join('\n')).toContain('Dry run: would file');
  });

  it('falls back to printing the report when gh is absent', async () => {
    const io = fakeIo();
    const api = fakeApi({ usageReport: usageFixture() });
    const runner = fakeRunner(() => ({
      code: 127,
      stdout: '',
      stderr: 'gh: not found',
    }));
    expect(
      await runCli(['gaps', '--json', '--create-issue'], {
        io,
        api,
        runner,
        env: {},
      })
    ).toBe(0);
    expect(io.err.join('\n')).toContain('gh is not installed');
    expect(io.err.join('\n')).toContain('Unrecognised disk usage: var');
  });
});
