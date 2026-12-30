import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { linkSync, symlinkSync, existsSync } from 'node:fs';
import { scan, scanEnvironment, sealReport } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { ShellEnv } from '../src/env/shell.js';
import { hostExecutor } from '../src/exec.js';
import { resolveOptions } from '../src/options.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, notLinux, sandboxed } from './helpers/skip.js';

function fixture() {
  const root = tempRoot();
  const env = fixtureEnv(root);
  const home = join(root, 'home');
  env.currentHome = home;
  env.vars = {};
  env.openPaths = async () => new Set();
  env.processes = async () => [];
  const add = (path) => writeBlob(join(home, path));
  return { env, home, root, add };
}

itUnless(sandboxed)(
  'protects idle datasets, unknown data and both offline and active homes even with legacy plans',
  async () => {
    const { env, home, root, add } = fixture();
    const dir = join(home, '.cache/formal-ai');
    const history = add('.cache/formal-ai/ephemeral/old/sessions/unique.jsonl');
    add('.cache/formal-ai/ephemeral/old/auth.json');
    add('.cache/formal-ai/wikidata/data');
    add('.cache/formal-ai/wiktionary-ru/dictionary');
    add('.cache/formal-ai/other/unknown');
    age(root, 40 * DAY_MS);
    add('.cache/formal-ai/ephemeral/live/daemon.log');
    const report = await scan(
      scanInput(env, [], { only: ['formal-ai-cache'] })
    );
    expect(report.items.length).toBe(4);
    expect(
      report.items.every((i) => i.action.type === 'none' && i.path !== dir)
    ).toBe(true);
    expect(
      report.items.find((i) => i.path.endsWith('ephemeral')).blockers.join()
    ).toContain('modified');
    expect(
      report.items.find((i) => i.path.endsWith('wikidata')).description
    ).toContain('dataset');
    const legacy = {
      ...report.items[0],
      path: dir,
      paths: [dir],
      action: { type: 'remove', paths: [dir] },
      blockers: [],
      tier: 'safe',
    };
    const audit = await clean(sealReport({ ...report, items: [legacy] }), {
      env,
      dryRun: true,
      audit: false,
    });
    expect(audit.plannedBytes).toBe(0);
    expect(existsSync(history)).toBe(true);
  }
);

itUnless(sandboxed)(
  'keeps database sidecars, unknown index versions, snapshots and Zoom components separate from cache siblings',
  async () => {
    const { env, home, root, add } = fixture();
    const support = 'Library/Application Support/';
    const zoom = 'Library/Caches/us.zoom.xos/ZoomCefWebView/';
    const qoder = `${support}Qoder/SharedClientCache/`;
    const history = '.codex/thread_history_99.sqlite';
    for (const suffix of ['', '-wal', '-shm']) {
      add(history + suffix);
    }
    for (const path of [
      'index/completion/v99',
      'index/meta',
      'index/graph',
      'cache',
    ]) {
      add(`${qoder + path}/data`);
    }
    add(`${support}Meta Sovereign/store/.snapshot-db-1-x/network.sqlite`);
    add(`${support}Meta Sovereign/store/media/data`);
    add(`${support}Qoder/Cache/data`);
    for (const path of [
      'component_crx_cache',
      'Widevine',
      'profile',
      'revocation',
    ]) {
      add(`${zoom + path}/data`);
    }
    age(root, 5 * DAY_MS);
    env.openPaths = async () => new Set([join(home, history)]);
    env.processes = async () => [
      { pid: 77, command: 'Qoder', name: 'Qoder', args: 'Qoder' },
    ];
    const { items } = await scan(scanInput(env, [], { scanners: ['global'] }));
    expect(items.filter((i) => i.action.type === 'none').length).toBe(10);
    expect(
      items.find((i) => i.path === join(home, support, 'Qoder', 'Cache')).action
        .type
    ).toBe('remove');
    expect(
      items.find((i) => i.path === join(home, history)).blockers.join()
    ).toContain('busy');
    expect(
      items.find((i) => i.path.endsWith('completion')).blockers.join()
    ).toContain('busy');
    expect(items.filter((i) => i.path.includes('ZoomCefWebView')).length).toBe(
      1
    );
    expect(
      items.find((i) => i.path.includes('snapshot-db')).description
    ).toContain('snapshot');
  }
);

itUnless(sandboxed, notLinux)(
  'reports alternate container installs without running native commands or reclaiming linked or pinned versions',
  async () => {
    const { home, root, add } = fixture();
    const file = add('.hive-native/install/global/node_modules/tool/data');
    const cache = add('.hive-native/install/cache/dep');
    linkSync(file, `${cache}2`);
    symlinkSync(file, `${cache}3`);
    add('.bun/hive-mind-cli-versions/tool-1/install/cache/dep');
    add('.bun/hive-mind-cli-versions/tool-2/install/cache/dep');
    add('.cache/node/corepack/v1/pnpm/1/pnpm');
    add('custom/install/cache/dep');
    add('pinned/v1/yarn/1/data');
    age(root, 2 * DAY_MS);
    const env = new ShellEnv(hostExecutor(), { homes: [home], tmpDirs: [] });
    env.currentHome = home;
    env.variables = async () => ({
      BUN_INSTALL: join(home, 'custom'),
      COREPACK_HOME: join(home, 'pinned'),
    });
    env.processes = async () => [];
    env.openPaths = async () => new Set([cache]);
    env.which = async (tool) => tool === 'bun';
    const items = await scanEnvironment(
      env,
      resolveOptions(
        scanInput(env, [], {
          noNative: false,
          only: ['bun-cache', 'corepack-store'],
        })
      )
    );
    expect(items.length).toBe(6);
    expect(
      items.every(
        (i) =>
          i.action.type === 'none' && i.blockers.length && i.tier !== 'safe'
      )
    ).toBe(true);
    expect(items.some((i) => i.path.includes('global'))).toBe(false);
    expect(
      items.find((i) => i.path.includes('.hive-native')).blockers.join()
    ).toContain('busy');
  }
);
