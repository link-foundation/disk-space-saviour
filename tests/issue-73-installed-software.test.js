/**
 * Installed software is not a cache: JetBrains Toolbox builds, the Steam
 * client library, global pip packages and editor user data left behind by
 * an uninstalled editor each need an explicit consent flag, and every
 * reason names the official uninstall path first (#73, #80, #81).
 */

import { describe, it, expect } from 'test-anywhere';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { clean } from '../src/clean.js';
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

function itemsFor(report, rule) {
  return report.items.filter((item) => item.rule === rule);
}

function writeText(target, text) {
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

describe('JetBrains Toolbox builds', () => {
  it('reports each product holding a build manifest', async () => {
    const root = tempRoot('dss-toolbox-');
    try {
      const home = join(root, 'home');
      const apps = join(
        home,
        '.local',
        'share',
        'JetBrains',
        'Toolbox',
        'apps'
      );
      writeBlob(
        join(apps, 'IntelliJ IDEA', 'ul', '2024.2', 'product-info.json'),
        64
      );
      writeBlob(
        join(apps, 'PyCharm', 'ch-1', '2024.2', 'product-info.json'),
        64
      );
      writeBlob(join(apps, 'stray', 'channel', 'build', 'notes.txt'), 64);
      age(root, DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['jetbrains-toolbox-apps'],
        })
      );
      const items = itemsFor(report, 'jetbrains-toolbox-apps');
      expect(items.map((item) => item.path).sort()).toEqual([
        join(apps, 'IntelliJ IDEA'),
        join(apps, 'PyCharm'),
      ]);
      expect(items[0].tier).toBe('moderate');
      expect(items[0].requiresConfirmation).toBe('removeJetbrainsToolboxApps');
      expect(items[0].reason).toMatch(/Toolbox/);
      expect(items[0].blockers).toEqual([]);
    } finally {
      removeRoot(root);
    }
  });
});

describe('Steam client data', () => {
  it('reports the library aggressive and launcher links moderate', async () => {
    const root = tempRoot('dss-steam-');
    try {
      const home = join(root, 'home');
      writeBlob(
        join(home, '.local', 'share', 'Steam', 'steamapps', 'common', 'data'),
        8192
      );
      mkdirSync(join(home, '.steam'), { recursive: true });
      age(root, DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['steam-client-data', 'steam-launcher-links'],
        })
      );
      const data = itemsFor(report, 'steam-client-data');
      expect(data.length).toBe(1);
      expect(data[0].tier).toBe('aggressive');
      expect(data[0].requiresConfirmation).toBe('removeSteamData');
      expect(data[0].reason).toMatch(/Steam Cloud/);
      const links = itemsFor(report, 'steam-launcher-links');
      expect(links.length).toBe(1);
      expect(links[0].tier).toBe('moderate');
      expect(links[0].requiresConfirmation).toBe('removeSteamData');
    } finally {
      removeRoot(root);
    }
  });

  it('blocks client data while Steam is running', async () => {
    const root = tempRoot('dss-steam-busy-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.local', 'share', 'Steam', 'steamapps', 'data'), 0);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.processes = async () => [
        { pid: 4242, name: 'steam', command: 'steam' },
      ];
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['steam-client-data'],
        })
      );
      const items = itemsFor(report, 'steam-client-data');
      expect(items[0].blockers.join(' ')).toMatch(/steam is running/);
    } finally {
      removeRoot(root);
    }
  });
});

describe('global pip packages', () => {
  it('reports each site-packages root in moderate behind consent', async () => {
    const root = tempRoot('dss-pip-');
    try {
      const home = join(root, 'home');
      const site = join(home, '.local', 'lib', 'python3.12', 'site-packages');
      writeBlob(join(site, 'bigpkg', 'data.bin'), 8192);
      age(root, DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['python-global-packages'],
        })
      );
      const items = itemsFor(report, 'python-global-packages');
      expect(items.map((item) => item.path)).toEqual([site]);
      expect(items[0].tier).toBe('moderate');
      expect(items[0].requiresConfirmation).toBe('removePythonPackages');
      expect(items[0].reason).toMatch(/pip uninstall/);
    } finally {
      removeRoot(root);
    }
  });
});

describe('VS Code user data leftovers', () => {
  it('reports orphan settings and workspace state in moderate', async () => {
    const root = tempRoot('dss-vscode-user-');
    try {
      const home = join(root, 'home');
      const user = join(home, '.config', 'Code', 'User');
      writeBlob(join(user, 'settings.json'), 512);
      writeBlob(join(user, 'workspaceStorage', 'ws', 'state.vscdb'), 4096);
      age(root, DAY_MS);
      const env = withoutVscode(fixtureEnv(root));
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['vscode-user-data-leftover'],
        })
      );
      const items = itemsFor(report, 'vscode-user-data-leftover');
      expect(items.map((item) => item.path)).toEqual([user]);
      expect(items[0].tier).toBe('moderate');
      expect(items[0].requiresConfirmation).toBe('removeVscodeUserData');
    } finally {
      removeRoot(root);
    }
  });

  it('keeps user data while an editor still uses it', async () => {
    const root = tempRoot('dss-vscode-user-kept-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.config', 'Code', 'User', 'settings.json'), 512);
      mkdirSync(join(home, '.var', 'app', 'com.visualstudio.code'), {
        recursive: true,
      });
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['vscode-user-data-leftover'],
        })
      );
      expect(itemsFor(report, 'vscode-user-data-leftover')).toEqual([]);
    } finally {
      removeRoot(root);
    }
  });
});

describe('snap rustup toolchains', () => {
  it('reports a stale release toolchain and keeps default and newest', async () => {
    const root = tempRoot('dss-snap-rustup-');
    try {
      const home = join(root, 'home');
      const toolchains = join(
        home,
        'snap',
        'rustup',
        'x1',
        '.rustup',
        'toolchains'
      );
      for (const name of [
        'stable-x86_64-unknown-linux-gnu',
        '1.75.0-x86_64-unknown-linux-gnu',
        '1.74.0-x86_64-unknown-linux-gnu',
      ]) {
        writeBlob(join(toolchains, name, 'bin', 'rustc'), 256);
      }
      writeText(
        join(home, 'snap', 'rustup', 'common', '.rustup', 'settings.toml'),
        'default_toolchain = "stable-x86_64-unknown-linux-gnu"\n'
      );
      age(root, 40 * DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['versions'],
          only: ['rustup-snap-toolchain'],
        })
      );
      const items = itemsFor(report, 'rustup-snap-toolchain');
      expect(items.map((item) => item.path)).toEqual([
        join(toolchains, '1.74.0-x86_64-unknown-linux-gnu'),
      ]);
      expect(items[0].tier).toBe('moderate');
      expect(items[0].requiresConfirmation).toBe(null);
    } finally {
      removeRoot(root);
    }
  });

  it('stays silent with a single toolchain install', async () => {
    const root = tempRoot('dss-snap-rustup-one-');
    try {
      const home = join(root, 'home');
      writeBlob(
        join(
          home,
          'snap',
          'rustup',
          'x1',
          'rustup',
          'toolchains',
          'stable-x86_64-unknown-linux-gnu',
          'bin',
          'rustc'
        ),
        256
      );
      age(root, 40 * DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['versions'],
          only: ['rustup-snap-toolchain'],
        })
      );
      expect(itemsFor(report, 'rustup-snap-toolchain')).toEqual([]);
    } finally {
      removeRoot(root);
    }
  });
});

describe('consent gate during clean', () => {
  it('skips without the flag and removes with it', async () => {
    const root = tempRoot('dss-consent-');
    try {
      const home = join(root, 'home');
      const site = join(home, '.local', 'lib', 'python3.12', 'site-packages');
      writeBlob(join(site, 'bigpkg', 'data.bin'), 8192);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['python-global-packages'],
        })
      );
      const base = {
        env,
        tier: 'moderate',
        dryRun: false,
        audit: false,
        now: () => Date.now(),
      };
      const refused = await clean(report, base);
      const skipped = refused.entries.find(
        (entry) => entry.rule === 'python-global-packages'
      );
      expect(skipped.status).toBe('skipped');
      expect(skipped.reason).toMatch(/needs --remove-python-packages/);
      expect(await env.exists(site)).toBe(true);

      const approved = await clean(report, {
        ...base,
        removePythonPackages: true,
      });
      const removed = approved.entries.find(
        (entry) => entry.rule === 'python-global-packages'
      );
      expect(removed.status).toBe('removed');
      expect(await env.exists(site)).toBe(false);
    } finally {
      removeRoot(root);
    }
  });
});
