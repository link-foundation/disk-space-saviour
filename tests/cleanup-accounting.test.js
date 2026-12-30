import { describe, it, expect } from 'test-anywhere';
import { join, posix } from 'node:path';
import { Cleaner, clean, finishAudit } from '../src/clean.js';
import { DiskObservations } from '../src/disk-observations.js';
import { ShellEnv } from '../src/env/shell.js';
import { formatAudit } from '../src/report.js';
import { makeItem } from '../src/items.js';
import { resolveOptions } from '../src/options.js';
import { scan } from '../src/scan.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

const MiB = 1024 * 1024;
const disk = (free) => ({ total: 1024 * MiB, free, used: 1024 * MiB - free });
const entry = (extra = {}) => ({
  id: 'one',
  env: 'host',
  envLabel: 'Host',
  rule: 'fixture',
  tier: 'safe',
  status: 'removed',
  plannedBytes: 80 * MiB,
  freedBytes: 80 * MiB,
  ...extra,
});
const report = { items: [], environments: [{ id: 'host', label: 'Host' }] };
async function audit(entries, extra = {}) {
  return finishAudit({ command: 'clean', entries, ...extra }, report, {
    audit: false,
  });
}

describe('cleanup attribution and observed available space (#61)', () => {
  it('labels aggregate, entry and environment estimates, including mixed entries', async () => {
    const result = await audit([
      entry({ freedEstimated: true, action: 'command' }),
      entry({ id: 'two' }),
    ]);
    const text = formatAudit(result);
    expect(result.freedEstimated).toBe(true);
    expect(result.environments.host.freedEstimated).toBe(true);
    expect(text).toContain('Freed 160 MiB (estimated)');
    expect(text).toMatch(/removed\s+80.0 MiB \(estimated\)/);
    expect(text).toContain('Host: freed 160 MiB (estimated)');
  });

  it('does not label measured-only bytes as estimated', async () => {
    const result = await audit([
      entry({ freedAccounting: 'hardlink-aware-measurement' }),
    ]);
    expect(result.freedEstimated).toBe(false);
    expect(formatAudit(result)).toContain('Freed 80.0 MiB');
    expect(formatAudit(result)).not.toContain('(estimated)');
  });

  it('labels dry-run projections consistently', async () => {
    const result = await audit([entry({ status: 'planned', freedBytes: 0 })], {
      dryRun: true,
    });
    const text = formatAudit(result);
    expect(text).toContain('Would free 80.0 MiB (estimated;');
    expect(text).toContain('Host: would free 80.0 MiB (estimated)');
    expect(text).toMatch(/planned\s+80.0 MiB \(estimated\)/);
  });
});

describe('filesystem capacity observations', () => {
  it('preserves a signed zero or negative observed delta and warns about material differences', async () => {
    for (const delta of [0, -MiB]) {
      const observations = new DiskObservations();
      let calls = 0;
      const env = {
        id: 'host',
        label: 'Host',
        path: posix,
        deviceId: async () => 1,
        diskUsage: async () => disk(100 * MiB + (calls++ ? delta : 0)),
      };
      await observations.before(env, { id: 'one', paths: ['/cache'] });
      const entries = [entry({ freedEstimated: true })];
      const filesystems = await observations.finish(entries);
      const result = await audit(entries, { filesystems });
      expect(filesystems[0].freeBytesDelta).toBe(delta);
      const text = formatAudit(result);
      expect(text).toContain('before:');
      expect(text).toContain('after:');
      expect(text).toContain(
        delta ? 'change: -1.0 MiB (observed' : 'change: +0 B (observed'
      );
      expect(text).toContain(
        'WARNING: observed available-space change differs materially'
      );
      expect(text.indexOf('change:')).toBeGreaterThan(text.indexOf('Freed '));
    }
  });

  it('deduplicates devices within an environment, keeps volumes and containers separate', async () => {
    const observations = new DiskObservations();
    const env = {
      id: 'host',
      label: 'Host',
      path: posix,
      diskUsage: async () => disk(100 * MiB),
      deviceId: async (target) => (target.startsWith('/other') ? 2 : 1),
    };
    await observations.before(env, {
      id: 'one',
      paths: ['/cache', '/cache2', '/other/cache'],
    });
    await observations.before(
      { ...env, id: 'container', label: 'Container' },
      { id: 'two', paths: ['/cache'] }
    );
    const filesystems = await observations.finish([
      entry(),
      entry({ id: 'two', env: 'container' }),
    ]);
    expect(filesystems.length).toBe(3);
    expect(filesystems[0].attributedBytes).toBeUndefined();
    expect(filesystems[1].attributedBytes).toBeUndefined();
    expect(filesystems[2].attributedBytes).toBe(80 * MiB);
  });

  it('does not substitute a different filesystem after a path disappears', async () => {
    const observations = new DiskObservations();
    let removed = false;
    const env = {
      id: 'host',
      label: 'Host',
      path: posix,
      deviceId: async (target) =>
        removed ? (target === '/mount/cache' ? null : 2) : 1,
      diskUsage: async () => (removed ? null : disk(100 * MiB)),
    };
    await observations.before(env, { id: 'one', paths: ['/mount/cache'] });
    removed = true;
    const filesystems = await observations.finish([entry()]);
    expect(filesystems[0].diskAfter).toBeUndefined();
    expect(formatAudit(await audit([entry()], { filesystems }))).toContain(
      'change: unavailable'
    );
  });
});

describe('capacity observation lifecycle', () => {
  it('discards stale observations and attribution across streamed passes', async () => {
    const observations = new DiskObservations();
    let available = true;
    const env = {
      id: 'host',
      path: posix,
      deviceId: async (target) => (target.startsWith('/other') ? 2 : 1),
      diskUsage: async () => (available ? disk(100 * MiB) : null),
    };
    await observations.before(env, { id: 'one', paths: ['/cache'] });
    await observations.finish([entry()]);
    expect(observations.records[0].diskAfter).not.toBeUndefined();
    expect(observations.records[0].attributedBytes).toBe(80 * MiB);
    await observations.before(env, { id: 'one', paths: ['/other/cache'] });
    available = false;
    await observations.finish([entry()]);
    for (const record of observations.records) {
      expect(record.diskAfter).toBeUndefined();
      expect(record.freeBytesDelta).toBeUndefined();
      expect(record.attributedBytes).toBeUndefined();
      expect(record.materialDifference).toBeUndefined();
    }
  });

  it('gets container filesystem identities without installing extra tools', async () => {
    const env = new ShellEnv({
      label: 'container',
      run: async (argv) => {
        expect(argv).toEqual(['stat', '-Lc', '%d', '--', '/cache']);
        return { code: 0, stdout: '12345\n', stderr: '' };
      },
    });
    expect(await env.deviceId('/cache')).toBe('12345');
    env.executor.run = async () => ({ code: 1, stdout: '', stderr: '' });
    expect(await env.deviceId('/cache')).toBeNull();
  });

  it('tolerates unavailable telemetry', async () => {
    const observations = new DiskObservations();
    await observations.before(
      {
        diskUsage: async () => {
          throw new Error('unavailable');
        },
      },
      { paths: ['/cache'] }
    );
    expect(await observations.finish([])).toEqual([]);
  });

  itUnless(sandboxed)(
    'captures the affected host filesystem during a real clean',
    async () => {
      const root = tempRoot();
      try {
        writeBlob(join(root, 'home/.npm/_cacache/blob'), 64 * 1024);
        const env = fixtureEnv(root);
        const options = scanInput(env, [], { scanners: ['global'] });
        age(root, 40 * DAY_MS);
        const report = await scan(options);
        let calls = 0;
        env.diskUsage = async () => disk(100 * MiB + (calls++ ? MiB : 0));
        const result = await clean(report, {
          ...options,
          audit: false,
        });
        expect(result.entries.some((entry) => entry.status === 'removed')).toBe(
          true
        );
        expect(result.filesystems.length).toBe(1);
        expect(result.filesystems[0].freeBytesDelta).toBe(MiB);
        expect(formatAudit(result)).toContain('(estimated)');
        expect(formatAudit(result)).toContain('change: +1.0 MiB (observed');
        const emptyReport = await scan(options);
        const emptyResult = await clean(emptyReport, {
          ...options,
          audit: false,
        });
        expect(
          emptyResult.entries.some((entry) => entry.status === 'removed')
        ).toBe(false);
        expect(emptyResult.filesystems.length).toBe(1);
        expect(emptyResult.filesystems[0].entryIds).toEqual([]);
        expect(emptyResult.filesystems[0].freeBytesDelta).toBe(0);
      } finally {
        removeRoot(root);
      }
    }
  );

  itUnless(sandboxed)(
    'marks command actions without a measurement as estimates',
    async () => {
      const root = tempRoot();
      try {
        const env = fixtureEnv(root);
        env.run = async () => ({ code: 0, stdout: '', stderr: '' });
        const item = makeItem(env, {
          rule: 'command-fixture',
          tier: 'safe',
          kind: 'cache',
          paths: [],
          bytes: MiB,
          action: { type: 'command', argv: ['fixture-command'] },
        });
        const cleaner = new Cleaner(
          { ...report, items: [item] },
          resolveOptions({ env, olderThan: 0, docker: false, audit: false })
        );
        const result = await cleaner.process(item);
        expect(result.status).toBe('removed');
        expect(result.freedEstimated).toBe(true);
        expect(formatAudit(await audit([result]))).toContain('(estimated)');
      } finally {
        removeRoot(root);
      }
    }
  );
});
