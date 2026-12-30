import { describe, expect } from 'test-anywhere';
import { existsSync, promises as fs, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { runCli } from '../src/cli.js';
import { clean } from '../src/clean.js';
import { reportFromLino } from '../src/lino.js';
import { makeItem, tierTotals } from '../src/items.js';
import { scan, sealReport } from '../src/scan.js';
import { fakeIo } from './helpers/doubles.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  removeRoot,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

function fixture(root) {
  const env = fixtureEnv(root);
  const cache = join(root, 'home', '.npm', '_cacache');
  const file = writeBlob(join(cache, 'blob'));
  age(root, 2 * DAY_MS);
  env.openPaths = async () => new Set();
  env.processes = async () => [];
  const api = {
    scan: (options) => scan({ ...options, env }),
    clean: (report, options) => clean(report, { ...options, env }),
  };
  const common = [
    '--no-docker',
    '--no-native',
    '--only',
    'npm-cache',
    '--min-size',
    '0',
    '--audit-dir',
    join(root, 'audit'),
    '--cache-dir',
    join(root, 'state'),
  ];
  return { api, cache, common, env, file };
}

describe('issue 96 cleanup previews', () => {
  itUnless(sandboxed)(
    'lists the checked paths and their sizes in a safe dry run',
    async () => {
      const root = tempRoot();
      try {
        const { api, cache, common, file } = fixture(root);
        const io = fakeIo();
        expect(
          await runCli(['clean', '--tier', 'safe', '--dry-run', ...common], {
            io,
            api,
          })
        ).toBe(0);
        const plan = reportFromLino(io.out[0]);
        const entry = plan.entries.find(
          (candidate) => candidate.rule === 'npm-cache'
        );
        expect(entry.status).toBe('planned');
        expect(entry.plannedPaths).toEqual([
          { path: cache, allocatedBytes: entry.plannedBytes },
        ]);
        expect(entry.plannedBytes).toBeGreaterThan(0);
        expect(io.err.join('\n')).toMatch(/would remove\s+.*KiB/);
        expect(io.err.join('\n')).toContain(cache);
        expect(existsSync(file)).toBe(true);
      } finally {
        removeRoot(root);
      }
    }
  );

  itUnless(sandboxed)(
    'sizes each path after removing open paths from the plan',
    async () => {
      const root = tempRoot();
      try {
        const { api, cache, common, env, file } = fixture(root);
        const first = writeBlob(join(root, 'stale-one.dat'), 8 * 1024);
        const second = writeBlob(join(root, 'stale-two.dat'), 16 * 1024);
        age(root, DAY_MS);
        env.openPaths = async () => new Set([file]);
        const originalScan = api.scan;
        api.scan = async (options) => {
          const report = await originalScan(options);
          const item = makeItem(env, {
            rule: 'npm-cache',
            paths: [cache, first, second],
            checks: { mtime: false, perPath: true },
          });
          report.items = [item];
          report.totals = tierTotals(report.items);
          return sealReport(report);
        };
        const io = fakeIo();
        expect(
          await runCli(['clean', '--dry-run', ...common], { io, api })
        ).toBe(0);
        const {
          entries: [entry],
        } = reportFromLino(io.out[0]);
        expect(entry.path).toBe(first);
        expect(entry.paths).toEqual([first, second]);
        expect(entry.plannedPaths.map(({ path }) => path)).toEqual([
          first,
          second,
        ]);
        expect(entry.plannedPaths[0].allocatedBytes).toBeGreaterThan(0);
        expect(entry.plannedPaths[1].allocatedBytes).toBeGreaterThan(
          entry.plannedPaths[0].allocatedBytes
        );
        expect(entry.skippedPaths[0].path).toBe(cache);
        expect(io.err.join('\n')).toMatch(
          /would remove[^\n]+stale-one\.dat"\n[^\n]+would remove[^\n]+stale-two\.dat"/
        );
        expect([file, first, second].every(existsSync)).toBe(true);
      } finally {
        removeRoot(root);
      }
    }
  );
});

describe('issue 96 scan coverage and blockers', () => {
  itUnless(sandboxed)(
    'shows which permission and liveness checks kept candidates and refreshes the scan when asked to ignore unreadable processes',
    async () => {
      const root = tempRoot();
      try {
        const { api, cache, common, env, file } = fixture(root);
        const denied = join(root, 'snapd-cache');
        env.options.fileFs = {
          ...fs,
          lstat(target) {
            if (target === denied) {
              return Promise.reject(
                Object.assign(new Error('permission denied'), {
                  code: 'EACCES',
                })
              );
            }
            return fs.lstat(target);
          },
        };
        common.unshift(denied);
        env.openPaths = async () => {
          env.unreadableProcesses = [
            { pid: process.pid, uid: null, name: 'unknown' },
          ];
          return new Set();
        };
        const scanned = fakeIo();
        expect(await runCli(['scan', ...common], { io: scanned, api })).toBe(1);
        const report = reportFromLino(scanned.out[0]);
        expect(report.environments[0].scope.roots[0].status).toBe(
          'inaccessible'
        );
        expect(report.totals.safe.bytes).toBe(0);
        expect(report.items[0].blockers[0]).toMatch(/unreadable process/);
        expect(report.environments[0].unreadableProcesses).toEqual({
          count: 1,
          category: 'permission-denied',
          ignored: false,
        });
        const { category, path, code } = report.errors[0];
        expect({ category, path, code }).toEqual({
          category: 'permission-denied',
          path: denied,
          code: 'EACCES',
        });
        const diagnostic = scanned.err.join('\n');
        expect(diagnostic).toContain(denied);
        expect(diagnostic).toContain('--ignore-unreadable');
        expect(diagnostic).toContain('safe 0 B');
        expect(diagnostic).toContain(
          `blocked: busy: unreadable process unknown (pid ${process.pid}, uid unknown) may use ${cache}`
        );

        const planned = fakeIo();
        expect(
          await runCli(
            [
              'clean',
              '--tier',
              'safe',
              '--dry-run',
              '--ignore-unreadable',
              ...common,
            ],
            { io: planned, api }
          )
        ).toBe(0);
        const plan = reportFromLino(planned.out[0]);
        expect(plan.entries[0].status).toBe('planned');
        expect(plan.report.errors).toEqual([]);
        expect(plan.report.notes.join()).toContain(denied);
        expect(plan.report.environments[0].unreadableProcesses.ignored).toBe(
          true
        );

        const saved = join(root, 'report.json');
        writeFileSync(saved, JSON.stringify(report));
        const fromReport = fakeIo();
        expect(
          await runCli(
            [
              'clean',
              '--dry-run',
              '--ignore-unreadable',
              '--from',
              saved,
              ...common,
            ],
            { io: fromReport, api }
          )
        ).toBe(0);
        expect(reportFromLino(fromReport.out[0]).entries[0].status).toBe(
          'planned'
        );
        expect(existsSync(file)).toBe(true);
      } finally {
        removeRoot(root);
      }
    }
  );

  itUnless(sandboxed)(
    'shows every candidate reason when no tier has reclaimable space',
    async () => {
      const root = tempRoot();
      try {
        const env = { id: 'host', label: 'host' };
        const blocked = Array.from({ length: 60 }, (_, index) =>
          makeItem(env, {
            path: `/cache/${index}`,
            bytes: 4096,
            blockers: [`test blocking reason ${index}`],
          })
        );
        const unknown = makeItem(env, {
          path: '/cache/unknown-layer',
          sizeUnknown: true,
          totalBytes: 8192,
        });
        const items = [...blocked, unknown];
        const report = {
          environments: [env],
          items,
          errors: [],
          totals: tierTotals(items),
        };
        const io = fakeIo();
        const api = { scan: async () => report };
        expect(
          await runCli(['scan', '--fresh', '--audit-dir', root], { io, api })
        ).toBe(0);
        const text = io.err.join('\n');
        expect(text.match(/blocked: test blocking reason/g)?.length).toBe(
          blocked.length
        );
        expect(text).toContain('blocked: test blocking reason 59');
        expect(text).toMatch(/unknown-layer[^\n]+freeable bytes unknown/);
      } finally {
        removeRoot(root);
      }
    }
  );
});
