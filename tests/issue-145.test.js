import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { existsSync, unlinkSync, symlinkSync, lstatSync } from 'node:fs';
import { scan } from '../src/scan.js';
import { clean } from '../src/clean.js';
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
  'previews mixed bytecode and rechecks source files before removal',
  async () => {
    const root = tempRoot();
    const dir = join(root, '__pycache__');
    const env = fixtureEnv(root);
    const a = writeBlob(join(dir, 'a.cpython-312.opt-1.pyc'));
    const b = writeBlob(join(dir, 'b.cpython-313.pyc'));
    writeBlob(join(root, 'a.py'));
    const source = writeBlob(join(root, 'b.py'));
    const kept = [
      'missing.cpython-312.pyc',
      'missing.cpython-313.pyc',
      'notes.txt',
      'nested/data',
    ].map((name) => writeBlob(join(dir, name)));
    const link = join(dir, 'a.cpython-311.pyc');
    symlinkSync(source, link, 'file');
    age(root, 40 * DAY_MS);
    const report = await scan(
      scanInput(env, [root], { scanners: ['projects'], minSize: '128K' })
    );
    const preview = await clean(report, { env, dryRun: true, audit: false });
    const entry = preview.entries[0];
    expect(entry.paths.sort()).toEqual([a, b].sort());
    expect(entry.skippedPaths.map((s) => s.reason).join()).toMatch(/orphaned/);
    expect(entry.skippedPaths.length).toBe(5);
    unlinkSync(source);
    const applied = await clean(report, { env, audit: false });
    expect(applied.entries[0].deletedPaths).toEqual([a]);
    expect(existsSync(a)).toBe(false);
    expect([b, ...kept].every((file) => existsSync(file))).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const remaining = await scan(
      scanInput(env, [root], { scanners: ['projects'] })
    );
    const held = await clean(remaining, { env, dryRun: true, audit: false });
    expect(held.plannedBytes).toBe(0);
    expect(held.skippedSelections[0].reasons.join()).toMatch(
      /orphaned bytecode/
    );
  }
);
