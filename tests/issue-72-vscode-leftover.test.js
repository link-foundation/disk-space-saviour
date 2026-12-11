/**
 * VS Code writes `~/.vscode/extensions`; when the editor is gone the whole
 * tree is a moderate leftover that needs an explicit flag, never a silent
 * safe-tier deletion.
 */

import { describe, it, expect } from 'test-anywhere';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { clean } from '../src/clean.js';
import { scan } from '../src/scan.js';
import { vscodeUsesExtensions } from '../src/vscode.js';
import {
  DAY_MS,
  age,
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';

const SYSTEM_MARKERS = [
  '/usr/share/code',
  '/usr/share/code-insiders',
  '/opt/visual-studio-code',
  '/opt/visual-studio-code-insiders',
  '/snap/code/current',
  '/var/lib/flatpak/app/com.visualstudio.code',
  '/Applications/Visual Studio Code.app',
  '/Applications/Visual Studio Code - Insiders.app',
];

/** A fixture env that pretends no VS Code exists anywhere on the host. */
function withoutVscode(env) {
  const exists = env.exists.bind(env);
  env.which = () => Promise.resolve(false);
  env.exists = (target) =>
    SYSTEM_MARKERS.includes(target) ? Promise.resolve(false) : exists(target);
  return env;
}

function extensionsTree(root) {
  const home = join(root, 'home');
  const extensions = join(home, '.vscode', 'extensions');
  writeBlob(join(extensions, 'publisher.one-1.0.0', 'extension.js'), 8192);
  writeBlob(join(extensions, 'publisher.two-2.0.0', 'extension.js'), 8192);
  age(root, 2 * DAY_MS);
  return { home, extensions };
}

describe('VS Code extension leftovers', () => {
  it('detects an editor through a command or an install marker', async () => {
    const base = {
      exists: () => Promise.resolve(false),
      which: () => Promise.resolve(false),
    };
    expect(await vscodeUsesExtensions(base, '/home/me')).toBe(false);

    expect(
      await vscodeUsesExtensions(
        { ...base, which: (name) => Promise.resolve(name === 'code') },
        '/home/me'
      )
    ).toBe(true);

    expect(
      await vscodeUsesExtensions(
        {
          ...base,
          exists: (target) =>
            Promise.resolve(
              target === '/home/me/.var/app/com.visualstudio.code'
            ),
        },
        '/home/me'
      )
    ).toBe(true);
  });

  it('reports the whole tree in moderate when no editor uses it', async () => {
    const root = tempRoot('dss-vscode-leftover-');
    try {
      const { extensions } = extensionsTree(root);
      const env = withoutVscode(fixtureEnv(root));
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['vscode-extensions-leftover'],
        })
      );
      const items = report.items.filter(
        (item) => item.rule === 'vscode-extensions-leftover'
      );
      expect(items.map((item) => item.path)).toEqual([extensions]);
      expect(items[0].tier).toBe('moderate');
      expect(items[0].kind).toBe('leftover');
      expect(items[0].requiresConfirmation).toBe('removeVscodeExtensions');
      expect(items[0].blockers).toEqual([]);
    } finally {
      removeRoot(root);
    }
  });

  it('does not report the tree while VS Code is installed', async () => {
    const root = tempRoot('dss-vscode-installed-');
    try {
      const { home } = extensionsTree(root);
      mkdirSync(join(home, '.var', 'app', 'com.visualstudio.code'), {
        recursive: true,
      });
      const env = fixtureEnv(root);
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['vscode-extensions-leftover'],
        })
      );
      expect(
        report.items.filter(
          (item) => item.rule === 'vscode-extensions-leftover'
        )
      ).toEqual([]);
    } finally {
      removeRoot(root);
    }
  });

  it('refuses to delete when the editor reappears before cleaning', async () => {
    const root = tempRoot('dss-vscode-recheck-');
    try {
      const { home, extensions } = extensionsTree(root);
      const env = withoutVscode(fixtureEnv(root));
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['vscode-extensions-leftover'],
        })
      );
      // Simulate installing VS Code after the scan but before clean.
      mkdirSync(join(home, '.var', 'app', 'com.visualstudio.code'), {
        recursive: true,
      });
      const audit = await clean(report, {
        env,
        tier: 'moderate',
        removeVscodeExtensions: true,
        dryRun: false,
        audit: false,
        now: () => Date.now(),
      });
      const entry = audit.entries.find(
        (item) => item.rule === 'vscode-extensions-leftover'
      );
      expect(entry.status).toBe('skipped');
      expect(entry.reason).toMatch(/uses these extensions again/);
      expect(await env.exists(extensions)).toBe(true);
    } finally {
      removeRoot(root);
    }
  });
});
