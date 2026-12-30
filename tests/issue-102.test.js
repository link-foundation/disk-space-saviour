import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { scanCoverage } from '../src/usage.js';
import { scan } from '../src/scan.js';
import { changedProjectMarkers } from '../src/scanners/project-markers.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

function fixture() {
  const root = tempRoot();
  const home = join(root, 'home');
  const tmp = join(root, 'folders', 'ab', 'user', 'T');
  const env = fixtureEnv(root);
  env.tmpDirs = async () => [tmp];
  env.openPaths = async () => new Set();
  env.processes = async () => [];
  const run = () => scan(scanInput(env, [home], { fresh: true, only: [root] }));
  return { root, home, tmp, env, run };
}

itUnless(sandboxed)(
  'recognises cache leaves and only stale OpenCode workdirs',
  async () => {
    const { root, home, tmp, run } = fixture();
    const safe = [
      join(home, 'Library/Caches/LocalSR'),
      join(tmp, '../C/com.browser.helper/com.apple.metal'),
      join(tmp, '../C/com.apple.wallpaper.caches'),
    ];
    const moderate = [
      join(home, '.cache/formal-ai/dataset'),
      join(home, 'Library/Caches/formal-ai/dataset'),
      join(home, '.cache/archive-public-sessions'),
      join(home, '.cache/x-ai-router/src'),
      join(home, '.cache/codex-runtimes/codex-primary-runtime'),
      join(home, 'Library/Application Support/LocalSR/models'),
      join(tmp, 'opencode/prm-release-check-20261220'),
    ];
    for (const dir of [...safe, ...moderate]) {
      writeBlob(join(dir, 'payload.pth'));
    }
    age(root, 2 * DAY_MS);
    writeBlob(join(tmp, 'opencode/live/output'));
    writeBlob(join(tmp, '../C/com.browser.helper/data'));
    const { items } = await run();
    expect(items.map((i) => i.path).sort()).toEqual(
      [...safe, ...moderate].sort()
    );
    expect(
      items
        .filter((i) => i.tier === 'safe')
        .map((i) => i.path)
        .sort()
    ).toEqual(safe.sort());
    expect(
      items
        .filter((i) => i.tier === 'moderate')
        .map((i) => i.path)
        .sort()
    ).toEqual(moderate.sort());
  }
);

itUnless(sandboxed)(
  'reports persistent state without cleanup actions',
  async () => {
    const { home, run } = fixture();
    const paths = [
      '.codex/sessions',
      '.codex/.hive-mind-sqlite-forks',
      '.codex/.hive-mind-sqlite',
      '.local/share/opencode/opencode.db',
      '.local/share/opencode/log',
      '.local/share/opencode/tool-output',
      '.local/share/opencode/snapshot',
      'Library/Application Support/package-registry-manager',
      'Library/Caches/package-registry-manager',
      'Library/Application Support/GitKrakenCLI',
    ].map((p) => join(home, p));
    for (const path of paths) {
      writeBlob(path.endsWith('.db') ? path : join(path, 'data'));
    }
    const { items } = await run();
    expect(items.map((i) => i.path).sort()).toEqual(paths.sort());
    const coverage = scanCoverage(
      home.replaceAll('\\', '/'),
      items.map((item) => ({
        ...item,
        path: item.path.replaceAll('\\', '/'),
      }))
    );
    expect(coverage.freeable).toBe(0);
    expect(coverage.blocked > 0).toBe(true);
    for (const item of items) {
      expect(item.kind).toBe('app-state');
      expect(item.action.type).toBe('none');
      expect(item.blockers.join()).toMatch(/report only/);
    }
  }
);

itUnless(sandboxed)(
  'recognises Playwright output and rechecks mixed contents',
  async () => {
    const { root, home, env, run } = fixture();
    const dirs = ['.playwright-cli', '.playwright-mcp'].map((name) =>
      join(home, 'Downloads/Claude Design', name)
    );
    for (const dir of dirs) {
      writeBlob(join(dir, 'console-2026-04-21T11-00-00-123Z.log'));
    }
    writeBlob(join(home, 'project/.playwright-cli/notes.txt'));
    age(root, 2 * DAY_MS);
    const { items } = await run();
    expect(items.map((i) => i.path).sort()).toEqual(dirs.sort());
    expect(items.every((item) => item.tier === 'moderate')).toBe(true);
    writeBlob(join(items[0].path, 'notes.txt'));
    expect(await changedProjectMarkers(env, items[0])).toBe(true);
  }
);

itUnless(sandboxed)(
  'keeps new, current and unrelated Meta Sovereign data',
  async () => {
    const { home, env, run } = fixture();
    const store = join(
      home,
      'Library/Application Support/Meta Sovereign/store'
    );
    const releases = join(store, 'runtime/releases');
    const old = join(releases, 'a'.repeat(64));
    const current = join(releases, 'b'.repeat(64));
    const newest = join(releases, 'c'.repeat(64));
    for (const dir of [old, current, newest, join(releases, 'notes')]) {
      writeBlob(join(dir, 'data.bin'));
    }
    writeBlob(join(store, 'data.lino'));
    age(store, 5 * DAY_MS);
    expect((await run()).items.map((i) => i.action.type)).toEqual(['none']);
    age(newest, 2 * DAY_MS);
    env.readLink = async (path) =>
      path === join(store, 'runtime/current') ? current : null;
    const { items } = await run();
    const releasesFound = items.filter((i) => i.action.type !== 'none');
    expect(releasesFound.map((i) => i.path)).toEqual([old]);
    expect(releasesFound[0].recheck.type).toBe('version');
  }
);
