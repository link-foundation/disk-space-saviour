import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { scan, SCANNERS } from '../src/scan.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  tempRoot,
  scanInput,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'yields large global queues to later scanners and keeps aggregates atomic',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    env.tmpDirs = async () => [join(root, 'tmp')];
    writeBlob(join(root, 'tmp/scratch/data'));
    env.which = async () => false;
    env.processes = async () => [];
    env.openPaths = async () => new Set();
    for (let i = 0; i < 73; i++) {
      writeBlob(join(root, 'home/.cache/gh', `run-log-${i}.zip`), 512);
    }
    writeBlob(join(root, 'home/.codex/sessions/held'));
    age(root, 2 * DAY_MS);
    const order = [];
    const onScanProgress = ({ rule, phase, remaining }) => {
      if (rule === 'temp-git-clones' && phase === 'expand') {
        order.push('clones');
      }
      if (rule === 'gh-run-log-cache' && phase === 'measure') {
        order.push(remaining);
      }
    };
    SCANNERS.afterGlobal = async () => {
      order.push('projects');
      return [];
    };
    try {
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global', 'afterGlobal'],
          onScanProgress,
          safeOnly: true,
        })
      );
      expect(report.errors).toEqual([]);
      expect(order).toEqual(['projects', 73, 41, 9, 'clones']);
      expect(report.items.length).toBe(1);
      expect(report.items[0].paths.length).toBe(73);
      expect(report.totals.safe.items).toBe(0);
    } finally {
      delete SCANNERS.afterGlobal;
    }
  }
);
