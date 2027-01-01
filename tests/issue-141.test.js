import { expect, it } from 'test-anywhere';
import { join, posix } from 'node:path';
import { scan } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { addedFiles, desktopUsage } from '../src/docker/desktop.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'attributes formal-ai activity per path and explains an empty plan',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    env.currentHome = join(root, 'home');
    const dir = join(env.currentHome, '.cache/formal-ai');
    const open = writeBlob(join(dir, 'wikidata/data'));
    writeBlob(join(dir, 'ruwiki-frequency/data'));
    writeBlob(join(dir, 'ephemeral/one/.codex/sessions/history'));
    age(root, 40 * DAY_MS);
    env.vars = {};
    env.processes = async () => [
      {
        pid: 77,
        name: 'codex',
        command: 'codex',
        args: 'codex --home /shared/.codex',
      },
    ];
    env.openPaths = async () =>
      new Set([open, join(dir, 'ephemeral/one/.codex/sessions/history')]);
    const report = await scan(
      scanInput(env, [], { only: ['formal-ai-cache'] })
    );
    expect(report.items.length).toBe(3);
    const idle = report.items.find((i) => i.path.endsWith('frequency'));
    expect(idle.description).toContain('dataset');
    expect(idle.blockers.join()).not.toContain('pid 77');
    expect(report.items.filter((i) => i.activity.evidence).length).toBe(2);
    const audit = await clean(report, {
      env,
      tier: 'moderate',
      audit: false,
      dryRun: true,
    });
    expect(audit.plannedBytes).toBe(0);
    expect(audit.skippedSelections.length).toBe(3);
    expect(audit.ruleSummary[0].blocked).toBe(3);
  }
);

it('keeps six mixed roots unknown and counts only proven single-link additions', async () => {
  const roots = ['/bun-cache', '/node-tmp-caches', '/npm-cache'];
  const env = {
    path: posix,
    scanPolicy: { mounts: [{ path: '/' }, { path: '/npm-cache/mount' }] },
    statMany: async (files) =>
      new Map(
        files.map((file) => [
          file,
          {
            type: roots.includes(file)
              ? 'dir'
              : file.endsWith('alias')
                ? 'symlink'
                : 'file',
            inode: file,
            nlink: file.endsWith('link') ? 2 : 1,
            bytes: 512,
          },
        ])
      ),
  };
  for (let i = 0; i < 2; i++) {
    const diff = `${roots
      .map((r) => `C ${r}\nA ${r}/file\nA ${r}/link\nA ${r}/alias/data`)
      .join('\n')}\nA /npm-cache/mount/private`;
    const container = { Mounts: [] };
    const measured = desktopUsage(
      env,
      new Map(roots.map((r) => [r, { bytes: 8192 }])),
      container,
      diff
    );
    await addedFiles(env, measured, diff, container);
    for (const u of measured.values()) {
      expect(u.sizeUnknown).toBe(true);
      expect(u.provenBytes).toBe(512);
      expect(u.bytes).toBe(0);
    }
  }
});

itUnless(sandboxed)(
  'retains configured and legacy roots and reports threshold omissions and uncertain activity',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    env.currentHome = join(root, 'home');
    env.vars = {
      XDG_CACHE_HOME: join(env.currentHome, 'xdg'),
      FORMAL_AI_CACHE_DIR: join(env.currentHome, 'custom'),
    };
    env.processes = async () => [];
    env.openPaths = async () => null;
    for (const path of [
      '.cache/formal-ai/wiktionary-pivot',
      'xdg/formal-ai/http',
      'custom/tatoeba',
    ]) {
      writeBlob(join(env.currentHome, path, 'file'));
    }
    const small = await scan(
      scanInput(env, [], { only: ['formal-ai-cache'], minSize: '1M' })
    );
    expect(small.items.length).toBe(0);
    expect(small.ruleSummary[0].filtered).toBe(3);
    const full = await scan(scanInput(env, [], { only: ['formal-ai-cache'] }));
    expect(full.items.length).toBe(3);
    expect(full.items.every((i) => i.description.includes('dataset'))).toBe(
      true
    );
    if (['linux', 'darwin'].includes(env.platform)) {
      expect(full.items.every((i) => i.activity.visibility === 'limited')).toBe(
        true
      );
    }
  }
);
