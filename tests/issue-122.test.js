import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { scan, sealReport, scanEnvironment } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { resolveOptions } from '../src/options.js';
import { ShellEnv } from '../src/env/shell.js';
import { hostExecutor } from '../src/exec.js';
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
  env.currentHome = join(root, 'home');
  env.processes = async () => [];
  env.openPaths = async () => new Set();
  env.which = async (tool) => tool === 'bun';
  const file = writeBlob(
    join(env.currentHome, 'Library/Caches/Homebrew/downloads/fresh.bin')
  );
  const options = scanInput(env, [], {
    only: ['homebrew-cache'],
    olderThan: '24h',
    cacheDir: join(root, 'state'),
  });
  return { env, file, options, root };
}

itUnless(sandboxed)(
  'keeps a fresh descendant during scan, saved-plan preview and actual cleanup',
  async () => {
    const { env, file, options, root } = fixture();
    age(root, 2 * DAY_MS);
    const report = await scan(options);
    expect(report.totals.safe.items).toBe(1);
    writeBlob(file);
    const warm = await scan(options);
    expect(warm.items[0].checks.mtime).toBe(true);
    expect(warm.items[0].blockers.join()).toContain('modified');
    const saved = sealReport(JSON.parse(JSON.stringify(report)));
    for (const dryRun of [true, false]) {
      const audit = await clean(saved, { env, dryRun, audit: false });
      expect(audit.entries[0].reason).toContain('modified');
      expect(audit.plannedBytes).toBe(0);
      expect(existsSync(file)).toBe(true);
    }
  }
);

itUnless(sandboxed)(
  'enforces a clean-time window on old reports and does not broaden it with native cache commands',
  async () => {
    const { env, options } = fixture();
    const only = ['bun-cache', 'homebrew-cache'];
    writeBlob(join(env.currentHome, '.bun/install/cache/dep/data'));
    const legacy = await scan({
      ...options,
      only,
      noNative: false,
      olderThan: 0,
    });
    expect(legacy.items.find((i) => i.rule === 'bun-cache').action.type).toBe(
      'command'
    );
    const audit = await clean(legacy, {
      env,
      staleAge: '24h',
      audit: false,
      dryRun: true,
    });
    expect(audit.plannedBytes).toBe(0);
    expect(audit.entries.length).toBe(2);
    const report = await scan({ ...options, only, noNative: false });
    expect(report.totals.safe.items).toBe(0);
    expect(report.items.every((i) => i.action.type === 'remove')).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'enforces explicit age through the container shell adapter',
  async () => {
    const { env, options } = fixture();
    const shell = new ShellEnv(hostExecutor(), {
      homes: [env.currentHome],
      tmpDirs: [],
    });
    shell.variables = async () => ({});
    shell.processes = async () => [];
    shell.openPaths = async () => new Set();
    const items = await scanEnvironment(shell, resolveOptions(options));
    expect(items[0].blockers.join()).toContain('modified');
  }
);

itUnless(sandboxed)(
  'holds an aggregate if a single member changed after sizing',
  async () => {
    const { env, options, root } = fixture();
    const dir = join(env.currentHome, 'Library/Logs/DiagnosticReports');
    writeBlob(join(dir, 'one'));
    const changed = writeBlob(join(dir, 'two'));
    age(root, 2 * DAY_MS);
    const report = await scan({ ...options, only: ['user-crash-reports'] });
    expect(report.items[0].paths.length).toBe(2);
    writeBlob(changed);
    const audit = await clean(report, {
      env,
      tier: 'moderate',
      audit: false,
      dryRun: true,
    });
    expect(audit.plannedBytes).toBe(0);
    expect(audit.entries[0].reason).toContain('modified');
  }
);

itUnless(sandboxed)(
  'keeps the longer age window when rebuilding a JSON report from 0.41.1',
  async () => {
    const { env, root, options } = fixture();
    age(root, 2 * DAY_MS);
    const saved = JSON.parse(JSON.stringify(await scan(options)));
    delete saved.options.explicitAge;
    // In 0.41.1 the alias was only normalized in the numeric field.
    saved.options.staleAge = '1h';
    age(root, DAY_MS / 2);
    const audit = await clean(saved, {
      env,
      dryRun: true,
      audit: false,
      minSize: 0,
    });
    expect(audit.plannedBytes).toBe(0);
    expect(audit.report.options.staleAgeMs).toBe(DAY_MS);
    expect(audit.report.items[0].blockers.join()).toContain('modified');
  }
);

itUnless(sandboxed)(
  'applies the same default and explicit hour to one saved cache report',
  async () => {
    const { env, file, options, root } = fixture();
    delete options.olderThan;
    for (const oldParent of [false, true]) {
      if (oldParent) {
        age(root, 2 * DAY_MS);
        writeBlob(file);
      }
      const report = await scan(options);
      const saved = JSON.parse(JSON.stringify(report));
      for (const olderThan of [undefined, '1h']) {
        const audit = await clean(saved, {
          env,
          only: options.only,
          olderThan,
          audit: false,
          dryRun: true,
          minSize: 0,
        });
        expect(audit.plannedBytes).toBe(0);
        expect(audit.report.items[0].blockers.join()).toContain('modified');
      }
      expect(report.items[0].checks.mtime).toBe(true);
    }
  }
);
