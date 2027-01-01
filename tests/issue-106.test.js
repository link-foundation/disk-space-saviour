import { expect } from 'test-anywhere';
import { existsSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { clean } from '../src/clean.js';
import { collectGaps } from '../src/gaps.js';
import { scan } from '../src/scan.js';
import {
  canonicalItemPath,
  scanCoverage,
  scanItems,
  usage,
} from '../src/usage.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  git,
  pushedRepo,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, noPosixShell, sandboxed } from './helpers/skip.js';

function fixture() {
  const root = tempRoot();
  const home = join(root, 'home');
  const env = fixtureEnv(root);
  env.processes = async () => [];
  env.openPaths = async () => new Set();
  const run = (roots, scanners = ['global', 'projects']) =>
    scan(scanInput(env, roots, { fresh: true, scanners }));
  const preview = async (report) => {
    const audit = await clean(report, {
      env,
      tier: 'safe',
      audit: false,
      dryRun: true,
    });
    return audit.entries
      .filter((e) => e.status === 'planned')
      .flatMap((e) => e.paths)
      .sort();
  };
  return { root, home, env, run, preview };
}

itUnless(sandboxed || noPosixShell)(
  'only previews idle verified profile leaves and accounts for state once',
  async () => {
    const { root, home, env, run, preview } = fixture();
    const support = join(home, 'Library/Application Support');
    const caches = join(home, 'Library/Caches');
    const app = join(support, 'Editor');
    const part = join(app, 'Partitions/work');
    const manager = 'package-registry-manager';
    const state = join(caches, manager);
    const profile = 'browser-profile/Default';
    const embedded = join(state, profile);
    const startup = join(caches, 'Firefox/Profiles/test.default/startupCache');
    writeBlob(join(startup, 'data'));
    writeBlob(join(part, 'Preferences'));
    writeBlob(join(support, manager, profile, 'Preferences'));
    const leaves = [startup];
    for (const dir of [part, embedded]) {
      for (const leaf of ['Cache', 'Code Cache']) {
        leaves.push(join(dir, leaf));
        writeBlob(join(dir, leaf, 'data'));
      }
      for (const file of [
        'Cookies',
        'IndexedDB/db',
        'Storage/db',
        'Service Worker/CacheStorage/data',
        'GPUCache/data',
      ]) {
        writeBlob(join(dir, file));
      }
    }
    writeBlob(join(app, 'Partitions/unmarked/Cache/data'));
    writeBlob(join(state, 'browser-profile-other/Default/Cache/data'));
    const linked = join(app, 'Partitions/linked-leaf');
    writeBlob(join(linked, 'Preferences'));
    age(root, 2 * DAY_MS);
    symlinkSync(startup, join(linked, 'Cache'));
    symlinkSync(part, join(app, 'Partitions/link'));
    symlinkSync(
      join(part, 'Preferences'),
      join(app, 'Partitions/unmarked/Preferences')
    );
    const report = await run();
    expect(await preview(report)).toEqual(leaves.sort());
    const parent = report.items.find((i) => i.path === state);
    expect(parent.action.type).toBe('none');
    const coverage = scanCoverage(canonicalItemPath(state), scanItems(report));
    expect(coverage.freeable > 0).toBe(true);
    expect(coverage.blocked).toBe(parent.bytes);
    expect(await preview(await run([part, embedded]))).toEqual(leaves);
    expect(
      parent.bytes +
        report.items
          .filter((i) => i.path.startsWith(embedded))
          .reduce((s, i) => s + i.bytes, 0)
    ).toBe((await env.usage(state, { mtime: false })).bytes);
    expect(await preview(await run([part, embedded], ['projects']))).toEqual(
      leaves.filter((p) => p !== startup)
    );
    env.processes = async () => [
      { name: 'package-registry-manager', pid: 20, cwd: root },
    ];
    expect(await preview(await run())).toEqual(
      leaves.filter((p) => !p.startsWith(state))
    );
    env.processes = async () =>
      ['Editor', 'Chromium', 'Firefox'].map((name, pid) => ({
        name,
        pid: pid + 10,
        cwd: root,
      }));
    expect(await preview(await run())).toEqual([]);
    env.processes = async () => [];
    env.openPaths = async () =>
      new Set([join(part, 'Cache/data'), join(embedded, 'Code Cache/data')]);
    writeBlob(join(startup, 'fresh'));
    expect(await preview(await run())).toEqual([]);
    env.openPaths = async () => new Set();
    unlinkSync(join(part, 'Preferences'));
    unlinkSync(join(support, manager, profile, 'Preferences'));
    expect(await preview(report)).toEqual([]);
  }
);

itUnless(sandboxed || noPosixShell)(
  'discovers only immediate cached Cargo builds and covers them in gaps',
  async () => {
    const { root, home, env, run, preview } = fixture();
    const cache = join(home, '.cache');
    const src = pushedRepo(join(cache, 'tool/src'));
    const target = join(src, 'target');
    writeFileSync(join(src, '.gitignore'), 'target/\n');
    writeFileSync(
      join(src, 'Cargo.toml'),
      '[package]\nname="demo"\nversion="0.1.0"\n'
    );
    git(src, 'add', '.');
    git(src, 'commit', '-qm', 'Manifest');
    git(src, 'push', '-q');
    const binary = writeBlob(join(target, 'release/demo'));
    writeBlob(join(target, 'semver-checks/data'));
    const installed = writeBlob(join(cache, 'tool/bin/demo'));
    const nested = join(cache, 'deep/other/src');
    writeBlob(join(nested, 'Cargo.toml'));
    writeBlob(join(nested, 'target/debug/demo'));
    age(root, 2 * DAY_MS);
    symlinkSync(join(cache, 'tool'), join(cache, 'linked'));
    const report = await run();
    expect(await preview(report)).toEqual([target]);
    expect(await preview(await run([src], ['projects']))).toEqual([target]);
    expect(report.totals.safe.bytes).toBe(
      report.items.find((i) => i.path === target).bytes
    );
    writeFileSync(join(root, 'dss-scan-fixture.json'), JSON.stringify(report));
    const disk = await usage({
      roots: [cache],
      auditDir: root,
      minSize: 1,
      jobs: 1,
    });
    expect(disk.roots[0].known.freeable).toBe(report.totals.safe.bytes);
    const checkout = report.items.find((i) => i.path === src);
    expect(checkout.rule).toBe('cached-tool-sources');
    expect(checkout.bytes + report.totals.safe.bytes).toBe(
      checkout.occupiedBytes
    );
    expect(disk.roots[0].known.blocked).toBe(checkout.bytes);
    expect(
      scanCoverage(canonicalItemPath(binary), scanItems(report)).item.path
    ).toBe(canonicalItemPath(target));
    expect(
      collectGaps(disk, { threshold: 1 }).some((g) =>
        canonicalItemPath(binary).startsWith(g.path)
      )
    ).toBe(false);
    env.openPaths = async () => new Set([binary]);
    expect(await preview(await run())).not.toContain(target);
    env.openPaths = async () => new Set();
    writeBlob(join(target, 'fresh'));
    expect(await preview(await run())).not.toContain(target);
    age(target, 2 * DAY_MS);
    git(src, 'add', '-f', 'target/release/demo');
    expect(await preview(await run())).not.toContain(target);
    git(src, 'reset', '--quiet', 'HEAD', 'target/release/demo');
    await clean(await run(), { env, tier: 'safe', audit: false });
    expect(existsSync(target)).toBe(false);
    expect(
      [installed, join(src, '.git'), join(src, 'Cargo.toml')].every((p) =>
        existsSync(p)
      )
    ).toBe(true);
  }
);
