/**
 * Unreadable root daemons must not block user caches merely because root can
 * read every path. Only ownership, arguments and daemon storage scope the
 * uncertainty; `ignoreUnreadable` skips it entirely.
 */

import { describe, it, expect } from 'test-anywhere';
import path from 'node:path';

import { blockerCondition } from '../src/conditions.js';
import { LivenessProbe } from '../src/liveness.js';

const NOW = 1_000_000_000_000;
const TARGET = '/home/me/.cache/yarn/v6';
const ANCESTORS = ['/home/me/.cache/yarn', '/home/me/.cache', '/home/me'];

function stats(uid = 1000, mode = 0o40700) {
  const entries = new Map([[TARGET, { type: 'dir', uid, gid: uid, mode }]]);
  for (const dir of ANCESTORS) {
    entries.set(dir, { type: 'dir', uid, gid: uid, mode });
  }
  return entries;
}

async function probe({ unreadable, entries = stats(), ignoreUnreadable }) {
  const env = {
    path: path.posix,
    processes: () => Promise.resolve([]),
    openPaths: () => Promise.resolve(new Set()),
    unreadableProcesses: unreadable,
    statMany: (targets) =>
      Promise.resolve(
        new Map(targets.map((target) => [target, entries.get(target)]))
      ),
    realPathMany: (targets) =>
      Promise.resolve(new Map(targets.map((target) => [target, target]))),
  };
  const result = new LivenessProbe(env, {
    staleAgeMs: 3600e3,
    now: () => NOW,
    ignoreUnreadable,
  });
  await result.refresh();
  await result.resolve([TARGET]);
  return result;
}

const rootDaemon = (extra = {}) => ({
  pid: 1,
  uid: 0,
  gid: 0,
  name: 'systemd',
  argv: ['/sbin/init', 'splash'],
  ...extra,
});

describe('unreadable process uncertainty', () => {
  it('does not block a user cache for an unrelated root daemon', async () => {
    const liveness = await probe({ unreadable: [rootDaemon()] });
    expect(liveness.uncertainUsage([TARGET])).toBe(null);
  });

  it('does not block when the target stat is missing', async () => {
    const liveness = await probe({
      unreadable: [rootDaemon()],
      entries: new Map(),
    });
    expect(liveness.uncertainUsage([TARGET])).toBe(null);
  });

  it('still blocks a root daemon that names the target without a stat', async () => {
    const liveness = await probe({
      unreadable: [
        rootDaemon({ name: 'dockerd', argv: ['/usr/bin/dockerd', TARGET] }),
      ],
      entries: new Map(),
    });
    expect(liveness.uncertainUsage([TARGET])).toMatch(
      /unreadable process dockerd \(pid 1, uid 0\) may use/
    );
  });

  it('blocks a path a root daemon names in its arguments', async () => {
    const liveness = await probe({
      unreadable: [
        rootDaemon({ name: 'dockerd', argv: ['/usr/bin/dockerd', TARGET] }),
      ],
    });
    expect(liveness.uncertainUsage([TARGET])).toMatch(
      /unreadable process dockerd \(pid 1, uid 0\) may use/
    );
  });

  it('blocks a cache owned by the unreadable non-root process', async () => {
    const liveness = await probe({
      unreadable: [
        {
          pid: 42,
          uid: 1000,
          gid: 1000,
          name: 'node',
          argv: ['/usr/bin/node', 'server.js'],
        },
      ],
    });
    expect(liveness.uncertainUsage([TARGET])).toMatch(
      /unreadable process node/
    );
  });

  it('skips an owned cache for an unreadable session helper', async () => {
    const liveness = await probe({
      unreadable: [
        {
          pid: 1368,
          uid: 1000,
          gid: 1000,
          name: '(sd-pam)',
          argv: ['(sd-pam)'],
        },
      ],
    });
    expect(
      liveness.uncertainUsage([TARGET], { busy: ['node', 'npm', 'yarn'] })
    ).toBe(null);
  });

  it('blocks an owned cache for an unreadable tool the item names', async () => {
    const liveness = await probe({
      unreadable: [
        {
          pid: 1369,
          uid: 1000,
          gid: 1000,
          name: 'node',
          argv: ['/usr/bin/node', 'server.js'],
        },
      ],
    });
    expect(
      liveness.uncertainUsage([TARGET], { busy: ['node', 'npm', 'yarn'] })
    ).toMatch(/unreadable process node/);
  });

  it('does not block a private cache of another non-root user', async () => {
    const liveness = await probe({
      unreadable: [
        {
          pid: 43,
          uid: 1001,
          gid: 1001,
          name: 'other',
          argv: ['/usr/bin/other'],
        },
      ],
    });
    expect(liveness.uncertainUsage([TARGET])).toBe(null);
  });

  it('skips the check when ignoreUnreadable is set', async () => {
    const liveness = await probe({
      unreadable: [
        rootDaemon({ name: 'dockerd', argv: ['/usr/bin/dockerd', TARGET] }),
      ],
      ignoreUnreadable: true,
    });
    expect(liveness.uncertainUsage([TARGET])).toBe(null);
  });

  it('groups the blocker as a named condition', () => {
    expect(
      blockerCondition(
        `busy: unreadable process systemd (pid 1, uid 0) may use ${TARGET}`
      )
    ).toEqual({
      key: 'unreadable',
      action:
        'process systemd becomes inspectable or --ignore-unreadable skips the uncertainty check',
    });
  });
});
