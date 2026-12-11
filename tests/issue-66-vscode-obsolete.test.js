/**
 * VS Code marks deactivated extension versions in `.obsolete`; the scanner
 * reports only existing directories listed there, as one safe item each.
 */

import { describe, it, expect } from 'test-anywhere';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  isMarkedObsolete,
  readObsoleteMarker,
} from '../src/obsolete-extensions.js';
import { scan } from '../src/scan.js';
import {
  DAY_MS,
  age,
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';

function extension(root, name, bytes = 4096) {
  const dir = join(root, name);
  writeBlob(join(dir, 'extension.js'), bytes);
  return dir;
}

describe('obsolete VS Code extensions', () => {
  it('reports directories that .obsolete marks and still exist', async () => {
    const root = tempRoot('dss-obsolete-');
    try {
      const home = join(root, 'home');
      const desktop = join(home, '.vscode', 'extensions');
      const server = join(home, '.vscode-server', 'extensions');
      const stale = extension(desktop, 'publisher.old-0.9.0');
      const active = extension(desktop, 'publisher.current-1.0.0');
      const staleServer = extension(server, 'publisher.old-0.8.0');
      writeFileSync(
        join(desktop, '.obsolete'),
        JSON.stringify({
          'publisher.old-0.9.0': true,
          'publisher.gone-0.1.0': true,
        })
      );
      writeFileSync(
        join(server, '.obsolete'),
        JSON.stringify({ 'publisher.old-0.8.0': true })
      );
      age(root, 2 * DAY_MS);

      const env = fixtureEnv(root);
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['vscode-obsolete-extensions'],
        })
      );
      const items = report.items.filter(
        (item) => item.rule === 'vscode-obsolete-extensions'
      );
      expect(items.map((item) => item.path).sort()).toEqual(
        [stale, staleServer].sort()
      );
      expect(items.every((item) => item.tier === 'safe')).toBe(true);
      expect(items.every((item) => item.blockers.length === 0)).toBe(true);
      expect(items.map((item) => item.path)).not.toContain(active);
    } finally {
      removeRoot(root);
    }
  });

  it('reads relative and absolute marker entries', async () => {
    const root = tempRoot('dss-obsolete-marker-');
    try {
      const extensions = join(root, 'extensions');
      mkdirSync(extensions, { recursive: true });
      const absolute = join(root, 'elsewhere', 'publisher.ext-1.0.0');
      writeFileSync(
        join(extensions, '.obsolete'),
        JSON.stringify({
          'publisher.old-0.1.0': true,
          'publisher.kept-0.2.0': false,
          [absolute]: true,
        })
      );
      const env = fixtureEnv(root);
      expect(await readObsoleteMarker(env, extensions)).toEqual([
        join(extensions, 'publisher.old-0.1.0'),
        absolute,
      ]);
    } finally {
      removeRoot(root);
    }
  });

  it('reports whether a directory is still marked obsolete', async () => {
    const root = tempRoot('dss-obsolete-recheck-');
    try {
      const extensions = join(root, 'extensions');
      const stale = join(extensions, 'publisher.old-0.1.0');
      mkdirSync(stale, { recursive: true });
      writeFileSync(
        join(extensions, '.obsolete'),
        JSON.stringify({ 'publisher.old-0.1.0': true })
      );
      const env = fixtureEnv(root);
      expect(await isMarkedObsolete(env, stale)).toBe(true);
      writeFileSync(join(extensions, '.obsolete'), '{}');
      expect(await isMarkedObsolete(env, stale)).toBe(false);
    } finally {
      removeRoot(root);
    }
  });
});
