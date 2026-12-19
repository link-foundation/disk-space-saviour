import { expect } from 'test-anywhere';
import { join, relative } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { usage } from '../src/usage.js';
import { collectGaps } from '../src/gaps.js';
import { runCli } from '../src/cli.js';
import { changedProjectMarkers } from '../src/scanners/project-markers.js';
import { scan } from '../src/scan.js';
import { fakeIo } from './helpers/doubles.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  removeRoot,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, noPosixShell, sandboxed } from './helpers/skip.js';

async function projectScan(root, flags = []) {
  const io = fakeIo();
  const env = fixtureEnv(root);
  env.openPaths = async () => new Set();
  env.processes = async () => [];
  const find = env.findDirs.bind(env);
  env.findDirs = (...args) => {
    env.recordAccessError(join(root, 'WebKit'), { code: 'EPERM' });
    env.recordAccessError(join(root, 'private'), { code: 'EACCES' }, true);
    return find(...args);
  };
  const code = await runCli(
    [
      'scan',
      relative(process.cwd(), join(root, 'project')),
      '--only-root',
      '--fresh',
      '--min-size',
      '0',
      '--json',
      '--audit-dir',
      join(root, 'audit'),
      ...flags,
    ],
    { io, api: { scan: (options) => scan({ ...options, env }) } }
  );
  return { code, report: JSON.parse(io.out[0] ?? '{}') };
}

itUnless(sandboxed)(
  'limits project discovery and keeps permission skips visible',
  async () => {
    const root = tempRoot();
    try {
      writeBlob(join(root, 'home', '.npm', '_cacache', 'blob'));
      writeBlob(join(root, 'project', 'traces', 'trace'));
      expect((await projectScan(root)).code).toBe(1);
      const { code, report } = await projectScan(root, ['--ignore-unreadable']);
      expect(code).toBe(0);
      expect(report.notes.join()).toMatch(/EPERM/);
      expect(report.notes.join()).toMatch(/Skipped 1 directory/);
      expect(report.errors).toEqual([]);
      expect(report.environments[0].scope.roots).toEqual([
        { path: join(root, 'project'), source: 'roots', status: 'searched' },
      ]);
      expect(report.items).toEqual([]);
      expect(report.docker).toBeNull();
    } finally {
      removeRoot(root);
    }
  }
);

itUnless(sandboxed)(
  'recognises marked project leaves and rejects lookalikes',
  async () => {
    const root = tempRoot();
    try {
      const project = join(root, 'project');
      const profile = '.app/accounts/default/browser-profile';
      const expected = [
        'Default/Cache',
        'Default/Code Cache',
        'Default/Service Worker/CacheStorage',
        'GraphiteDawnCache',
        'component_crx_cache',
      ].map((leaf) => join(project, profile, leaf));
      for (const dir of expected) {
        writeBlob(join(dir, 'payload'));
      }
      writeFileSync(join(project, profile, 'Default', 'Preferences'), '{}');
      const cache = join(project, '.app', 'cache');
      const key = `${'a'.repeat(64)}.lino`;
      writeBlob(join(cache, key));
      writeFileSync(join(cache, `${key}.sha256`), 'b'.repeat(64));
      writeBlob(join(cache, key.replace('.lino', '.links')));
      const out = join(project, 'examples', 'app', 'out');
      writeBlob(
        join(out, 'mac', 'Example.app', 'Contents', 'Resources', 'app.asar')
      );
      writeFileSync(
        join(out, '..', 'package.json'),
        JSON.stringify({ scripts: { package: 'electron-builder --dir' } })
      );
      for (const leaf of [
        'dist/source.js',
        'build/notes',
        `accounts/default/cache/${key}`,
        'Default/Cache/notes',
        'traces/log',
        '.deploy/vac-qa-pr110/file',
        'local-1/data',
        'telegram-live-audit-1/log',
        'docs/file',
        'data/blob',
      ]) {
        writeBlob(join(project, leaf));
      }
      age(root, 2 * DAY_MS);
      const { report } = await projectScan(root, [
        '--ignore-unreadable',
        '--max-depth',
        '8',
      ]);
      expect(report.items?.map((item) => item.path).sort()).toEqual(
        [...expected, cache, out].sort()
      );
      expect(report.totals.safe.items).toBe(expected.length + 2);
      const item = report.items.find((entry) => entry.path === cache);
      const env = fixtureEnv(root);
      expect(await changedProjectMarkers(env, item)).toBe(false);
      writeBlob(join(cache, 'notes.txt'));
      expect(await changedProjectMarkers(env, item)).toBe(true);
    } finally {
      removeRoot(root);
    }
  }
);

itUnless(sandboxed)(
  'accepts web builds only with the corresponding build command and output structure',
  async () => {
    const root = tempRoot();
    try {
      const app = join(root, 'project');
      for (const name of ['dist', 'build', 'out']) {
        writeBlob(join(app, name, 'index.html'));
        writeBlob(join(app, name, 'assets', 'index-A3F99.js'));
      }
      writeFileSync(
        join(app, 'package.json'),
        JSON.stringify({
          scripts: { build: 'vite build', legacy: 'react-scripts build' },
        })
      );
      const { report } = await projectScan(root);
      expect(report.items.map((item) => item.path).sort()).toEqual(
        ['build', 'dist'].map((name) => join(app, name))
      );
    } finally {
      removeRoot(root);
    }
  }
);

itUnless(noPosixShell, sandboxed)(
  'uses the saved relative-root scan to separate covered caches from unknown siblings',
  async () => {
    const root = tempRoot();
    try {
      const project = join(root, 'project');
      const profile = join(project, 'profile');
      writeBlob(join(profile, 'Cache', 'object'));
      writeBlob(join(profile, 'Local Storage', 'user-data'));
      await projectScan(root, ['--ignore-unreadable']);
      const options = {
        roots: [project],
        platform: 'linux',
        minSize: 1,
        auditDir: join(root, 'audit'),
      };
      const result = await usage(options);
      expect(
        result.roots[0].known.blocked + result.roots[0].known.freeable
      ).toBeGreaterThan(0);
      expect(
        collectGaps(result, { threshold: 1 }).map((gap) => gap.path)
      ).toEqual([join(profile, 'Local Storage')]);

      // Writable-layer attribution can leave a recognised cache at zero bytes.
      const audit = JSON.parse(readFileSync(result.scan.file, 'utf8'));
      audit.report.items[0].bytes = 0;
      writeFileSync(result.scan.file, JSON.stringify(audit));
      const unknownSize = await usage(options);
      expect(
        collectGaps(unknownSize, { threshold: 1 }).map((gap) => gap.path)
      ).toEqual([join(profile, 'Local Storage')]);
    } finally {
      removeRoot(root);
    }
  }
);
