/**
 * Blocked space is reported by the condition that frees it: quitting an
 * app, a session ending, files closing or the activity window passing.
 */

import { describe, it, expect } from 'test-anywhere';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  blockedConditions,
  blockerCondition,
  exitedBlockerPids,
  pidAlive,
} from '../src/conditions.js';
import { LocalEnv } from '../src/env/local.js';
import { LivenessProbe } from '../src/liveness.js';
import {
  conditionsSection,
  conditionsWarning,
  incompleteScanLines,
} from '../src/report.js';
import { removeRoot, tempRoot } from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

const MiB = 1024 * 1024;
const blocked = (bytes, tier, ...blockers) => ({ bytes, tier, blockers });

describe('blocker conditions', () => {
  it('names what has to stop for each blocker', () => {
    expect(blockerCondition('busy: Telegram is running (pid 5)')).toEqual({
      key: 'quit:Telegram',
      action: 'quit Telegram',
    });
    expect(
      blockerCondition(
        'busy: Music is running (pid 31) and owns com.apple.Music'
      ).action
    ).toBe('quit Music');
    expect(
      blockerCondition('busy: npm is running in /work/app (pid 9)').action
    ).toBe('npm (pid 9) in /work/app exits');
    expect(
      blockerCondition('busy: in use: /a/b (pid 7, Claude Code)').action
    ).toBe('Claude Code (pid 7) exits');
    expect(
      blockerCondition('busy: modified 5m ago, inside the 1h activity window')
        .action
    ).toBe('they stay untouched for the 1h activity window');
    expect(
      blockerCondition('scan incomplete: scan time budget exceeded').action
    ).toBe('a later scan finishes measuring them (scan time budget exceeded)');
    expect(blockerCondition('3 files inside /w tracked by Git')).toBe(null);
  });

  it('groups items by the conditions that free all their blockers', () => {
    const result = blockedConditions([
      blocked(700 * MiB, 'moderate', 'busy: Telegram is running (pid 5)'),
      blocked(20 * MiB, 'safe', 'busy: Telegram is running (pid 5)'),
      blocked(
        230 * MiB,
        'moderate',
        'locked by running Claude Code (pid 8, /locks/2.1.lock)',
        'busy: in use: /versions/2.1 (pid 8, claude)'
      ),
      blocked(64 * MiB, 'safe', 'Playwright in /app still uses webkit-1'),
    ]);
    expect(result.conditions).toEqual([
      {
        action: 'quit Telegram',
        items: 2,
        bytes: 720 * MiB,
        tiers: { moderate: 700 * MiB, safe: 20 * MiB },
      },
      {
        action: 'the Claude Code session (pid 8) ends',
        items: 1,
        bytes: 230 * MiB,
        tiers: { moderate: 230 * MiB },
      },
    ]);
    expect(result.other).toEqual({ items: 1, bytes: 64 * MiB, itemIds: [] });
  });

  it('warns about conditional space and lists it in the report', () => {
    const totals = blockedConditions([
      blocked(700 * MiB, 'moderate', 'busy: Telegram is running (pid 5)'),
      blocked(64 * MiB, 'safe', 'Playwright in /app still uses webkit-1'),
    ]);
    expect(conditionsWarning(totals)).toBe(
      '700 MiB more frees only once something stops using it: quit Telegram (700 MiB). See FREEABLE ON CONDITIONS.'
    );
    const section = conditionsSection(totals).join('\n');
    expect(section).toMatch(/quit Telegram \(1 item: moderate 700 MiB\)/);
    expect(section).toMatch(/kept for other reasons .*: 1 item/);
    expect(conditionsWarning({ conditions: [] })).toBe(null);
  });
});

describe('who keeps a path busy', () => {
  it('names the process holding a file open and the app it runs from', async () => {
    const env = {
      path: path.posix,
      processes: () =>
        Promise.resolve([
          {
            pid: 1206,
            name: 'stable',
            executable: '/Applications/Warp.app/Contents/MacOS/stable',
          },
        ]),
      openPaths: () => Promise.resolve(new Set(['/cache/warp/update.zip'])),
      openPathPids: new Map([['/cache/warp/update.zip', 1206]]),
      bundleIdentifier: () => Promise.resolve('dev.warp.Warp-Stable'),
    };
    const live = new LivenessProbe(env, { staleAgeMs: 3600e3 });
    await live.refresh();
    expect(
      live.busyReason({ paths: ['/cache/warp'], checks: { mtime: false } })
    ).toBe('in use: /cache/warp/update.zip (pid 1206, Warp (stable))');
    expect(
      live.busyReason({
        paths: ['/elsewhere'],
        checks: { busy: ['stable'], mtime: false },
      })
    ).toBe('Warp (stable) is running (pid 1206)');
  });

  it('names the process whose command line runs from a path', async () => {
    const env = {
      path: path.posix,
      processes: () =>
        Promise.resolve([
          {
            pid: 8593,
            name: 'node',
            command:
              'node /npx/abc/node_modules/.bin/playwright-mcp --headless',
          },
        ]),
      openPaths: () => Promise.resolve(new Set()),
    };
    const live = new LivenessProbe(env, { staleAgeMs: 3600e3 });
    await live.refresh();
    const reason = live.busyReason({
      paths: ['/npx/abc'],
      checks: { mtime: false },
    });
    expect(reason).toBe(
      'in use: /npx/abc/node_modules/.bin/playwright-mcp (pid 8593, node)'
    );
    expect(blockerCondition(`busy: ${reason}`).action).toBe(
      'node (pid 8593) exits'
    );
  });

  itUnless(
    sandboxed,
    process.platform === 'win32' && 'Windows ignores POSIX directory modes',
    process.getuid?.() === 0 && 'root enters every directory'
  )(
    'collapses access errors inside directories this user cannot enter',
    async () => {
      const root = tempRoot('dss-foreign-');
      const locked = path.join(root, 'tmp-mount-a');
      mkdirSync(locked);
      chmodSync(locked, 0o000);
      try {
        const env = new LocalEnv({});
        const error = Object.assign(new Error('denied'), { code: 'EACCES' });
        env.recordAccessError(path.join(locked, 'ms-playwright'), error);
        env.recordAccessError(path.join(root, 'Sandbox'), error);
        const denied = path.join(root, 'Sandbox');
        const message = `Skipped ${denied} (permission denied, EACCES). Check read and directory search permissions or scan as the owner.`;
        const note = `Skipped 1 directory because this user lacks access (for example ${locked}). Scan as the owner to inspect these directories.`;
        expect(await env.accessErrorMessages()).toEqual([message, note]);
        expect(await env.accessErrorReport()).toEqual({
          errors: [
            {
              path: denied,
              code: 'EACCES',
              category: 'permission-denied',
              message,
            },
          ],
          notes: [note],
        });
      } finally {
        chmodSync(locked, 0o700);
        removeRoot(root);
      }
    }
  );
});

describe('stale saved scans', () => {
  it('names host processes from blockers that have exited', () => {
    const report = {
      items: [
        { env: 'host', blockers: ['busy: Telegram is running (pid 5)'] },
        {
          env: 'host',
          blockers: [
            'locked by running Claude Code (pid 8, /locks/2.1.lock)',
            'busy: in use: /v/2.1 (pid 8, claude)',
          ],
        },
        { env: 'docker:web', blockers: ['busy: node is running (pid 9)'] },
        { env: 'host', blockers: [] },
      ],
    };
    expect(exitedBlockerPids(report, (pid) => pid === 8)).toEqual([5]);
    expect(exitedBlockerPids(report, () => true)).toEqual([]);
    expect(pidAlive(process.pid)).toBe(true);
  });
});

describe('plans built on an incomplete scan', () => {
  it('warns that unreached items were not considered', () => {
    expect(
      incompleteScanLines([{ label: 'host', status: 'budget-exceeded' }])
    ).toEqual([
      'WARNING: the scan of host behind this plan stopped early (budget-exceeded), so items it did not reach were not considered; rerun with a larger --scan-budget (for example --scan-budget 30m).',
    ]);
    expect(incompleteScanLines(undefined)).toEqual([]);
  });
});
