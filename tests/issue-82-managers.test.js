/**
 * Package managers install software into the home directory: Pixi keeps its
 * binary, environments and manifests in ~/.pixi and its download cache in
 * ~/.cache/rattler; Homebrew keeps its prefix and its caches (#82). Caches
 * are safe to clear; installation roots sit in moderate behind an explicit
 * consent flag, are held while the manager runs, and their shell config
 * lines can be cleaned with a backup written first.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { describe, it, expect } from 'test-anywhere';

import { clean } from '../src/clean.js';
import { LivenessProbe } from '../src/liveness.js';
import { formatAudit } from '../src/report.js';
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

function itemsFor(report, rule) {
  return report.items.filter((item) => item.rule === rule);
}

function writeText(target, text) {
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

/** Config file content: the given lines, each terminated by a newline. */
function lines(...values) {
  return `${values.join('\n')}\n`;
}

describe('Pixi', () => {
  it('reports the rattler cache safe and the installation moderate behind consent', async () => {
    const root = tempRoot('dss-pixi-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.cache', 'rattler', 'pkgs', 'pkg.tar.zst'), 8192);
      writeBlob(join(home, '.pixi', 'bin', 'pixi'), 4096);
      writeBlob(
        join(home, '.pixi', 'envs', 'default', 'conda-meta', 'x.json'),
        64
      );
      age(root, DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['pixi-cache', 'pixi-install'],
        })
      );
      const cache = itemsFor(report, 'pixi-cache');
      expect(cache.length).toBe(1);
      expect(cache[0].path).toBe(join(home, '.cache', 'rattler'));
      expect(cache[0].tier).toBe('safe');
      expect(cache[0].requiresConfirmation).toBe(null);
      expect(cache[0].checks.busy).toContain('pixi');

      const install = itemsFor(report, 'pixi-install');
      expect(install.length).toBe(1);
      expect(install[0].path).toBe(join(home, '.pixi'));
      expect(install[0].tier).toBe('moderate');
      expect(install[0].requiresConfirmation).toBe('removePixi');
      expect(install[0].reason).toMatch(/reinstall Pixi/);
      expect(install[0].checks.searchPath).toBe(false);
      expect(install[0].checks.mtime).toBe(true);
    } finally {
      removeRoot(root);
    }
  });

  it('follows PIXI_HOME and RATTLER_CACHE_DIR', async () => {
    const root = tempRoot('dss-pixi-vars-');
    try {
      const home = join(root, 'home');
      const pixiHome = join(root, 'custom-pixi');
      const rattler = join(root, 'custom-rattler');
      writeBlob(join(pixiHome, 'bin', 'pixi'), 4096);
      writeBlob(join(rattler, 'pkgs', 'pkg.tar.zst'), 8192);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.currentHome = home;
      env.vars = { PIXI_HOME: pixiHome, RATTLER_CACHE_DIR: rattler };
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['pixi-cache', 'pixi-install'],
        })
      );
      expect(itemsFor(report, 'pixi-install')[0].path).toBe(pixiHome);
      expect(itemsFor(report, 'pixi-cache')[0].path).toBe(rattler);
    } finally {
      removeRoot(root);
    }
  });

  it('blocks removal while pixi runs', async () => {
    const root = tempRoot('dss-pixi-busy-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.pixi', 'bin', 'pixi'), 0);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.processes = async () => [
        { pid: 4242, name: 'pixi', command: 'pixi run app' },
      ];
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['pixi-install'],
        })
      );
      const items = itemsFor(report, 'pixi-install');
      expect(items[0].blockers.join(' ')).toMatch(/pixi is running/);
    } finally {
      removeRoot(root);
    }
  });
});

describe('Homebrew', () => {
  it('reports the prefix moderate behind consent and caches safe', async () => {
    const root = tempRoot('dss-brew-');
    try {
      const home = join(root, 'home');
      writeBlob(
        join(home, '.linuxbrew', 'Cellar', 'wget', '1.21', 'bin', 'wget'),
        8192
      );
      writeBlob(join(home, '.cache', 'Homebrew', 'wget--1.21.tar.gz'), 4096);
      writeBlob(
        join(home, 'Library', 'Logs', 'Homebrew', 'wget', '01.log'),
        64
      );
      age(root, DAY_MS);
      const report = await scan(
        scanInput(fixtureEnv(root), [], {
          scanners: ['global'],
          only: ['homebrew-prefix', 'homebrew-cache'],
        })
      );
      // The runner may ship a real Homebrew prefix; only the fixture one is
      // under test.
      const prefix = itemsFor(report, 'homebrew-prefix').filter((item) =>
        item.path.startsWith(home)
      );
      expect(prefix.length).toBe(1);
      expect(prefix[0].path).toBe(join(home, '.linuxbrew'));
      expect(prefix[0].tier).toBe('moderate');
      expect(prefix[0].requiresConfirmation).toBe('removeHomebrew');
      expect(prefix[0].reason).toMatch(/uninstall script/);
      expect(prefix[0].checks.searchPath).toBe(false);
      expect(prefix[0].blockers).toEqual([]);

      const cache = itemsFor(report, 'homebrew-cache');
      expect(cache.length).toBe(2);
      expect(cache.every((item) => item.tier === 'safe')).toBe(true);
      expect(cache.every((item) => item.checks.busy.includes('brew'))).toBe(
        true
      );
      expect(
        cache.some(
          (item) => item.path === join(home, 'Library', 'Logs', 'Homebrew')
        )
      ).toBe(true);
    } finally {
      removeRoot(root);
    }
  });

  it('blocks removal while brew runs', async () => {
    const root = tempRoot('dss-brew-busy-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.linuxbrew', 'bin', 'brew'), 0);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.processes = async () => [
        { pid: 4343, name: 'brew', command: 'brew install wget' },
      ];
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['homebrew-prefix'],
        })
      );
      const items = itemsFor(report, 'homebrew-prefix');
      expect(items[0].blockers.join(' ')).toMatch(/brew is running/);
    } finally {
      removeRoot(root);
    }
  });

  it('blocks a root-owned prefix up front', async () => {
    const root = tempRoot('dss-brew-root-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.linuxbrew', 'bin', 'brew'), 0);
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.parentWritable = () => Promise.resolve(false);
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['homebrew-prefix'],
        })
      );
      const items = itemsFor(report, 'homebrew-prefix');
      expect(items[0].blockers.join(' ')).toMatch(
        /owned by another user; run as root/
      );
    } finally {
      removeRoot(root);
    }
  });
});

describe('PATH entries inside a manager root', () => {
  const NOW = Date.parse('2026-01-01T00:00:00Z');
  const pixiRoot = '/home/me/.pixi';

  async function pathProbe(processes) {
    const env = {
      path: posix,
      processes: () => Promise.resolve(processes),
      openPaths: () => Promise.resolve(new Set()),
      realPathMany: (targets) =>
        Promise.resolve(new Map(targets.map((target) => [target, null]))),
    };
    const probe = new LivenessProbe(env, {
      staleAgeMs: 3600e3,
      now: () => NOW,
    });
    await probe.refresh();
    await probe.resolve([pixiRoot]);
    return probe;
  }

  function itemWith(searchPath) {
    return {
      rule: 'pixi-install',
      paths: [pixiRoot],
      newestMtimeMs: NOW - DAY_MS,
      checks: { busy: ['pixi'], cwd: null, mtime: false, searchPath },
    };
  }

  it('counts a PATH entry inside the root as use by default', async () => {
    const probe = await pathProbe([
      { pid: 12, name: 'sh', searchPath: ['/usr/bin', `${pixiRoot}/bin`] },
    ]);
    expect(probe.busyReason(itemWith(true))).toMatch(
      new RegExp(`on the PATH of sh \\(pid 12\\): ${pixiRoot}/bin`)
    );
  });

  it('ignores the PATH entry when the rule opts out', async () => {
    const probe = await pathProbe([
      { pid: 12, name: 'sh', searchPath: ['/usr/bin', `${pixiRoot}/bin`] },
    ]);
    expect(probe.busyReason(itemWith(false))).toBe(null);
  });
});

describe('shell config cleanup for Pixi', () => {
  const BASHRC = lines(
    '# ~/.bashrc',
    'export EDITOR=vim',
    'eval "$(pixi shellhook)"',
    'export PATH="$HOME/.pixi/bin:$PATH"',
    'export PIXI_HOME="$HOME/.pixi"'
  );

  function shellFixture(root) {
    const home = join(root, 'home');
    writeBlob(join(home, '.pixi', 'bin', 'pixi'), 4096);
    writeText(join(home, '.bashrc'), BASHRC);
    age(root, DAY_MS);
    const env = fixtureEnv(root);
    env.currentHome = home;
    return { home, env };
  }

  async function scanPixi(env) {
    const report = await scan(
      scanInput(env, [], {
        scanners: ['global'],
        only: ['pixi-install'],
      })
    );
    return report;
  }

  it('previews the exact lines in a dry run and leaves files alone', async () => {
    const root = tempRoot('dss-shell-preview-');
    try {
      const { home, env } = shellFixture(root);
      const report = await scanPixi(env);
      const audit = await clean(report, {
        env,
        tier: 'moderate',
        dryRun: true,
        audit: false,
        removePixi: true,
        cleanShellConfig: true,
        backupDir: join(root, 'backups'),
        now: () => Date.now(),
      });
      const entry = audit.entries.find((e) => e.rule === 'pixi-install');
      expect(entry.status).toBe('planned');
      expect(entry.shellPreview.map((line) => line.text)).toEqual([
        'eval "$(pixi shellhook)"',
        'export PATH="$HOME/.pixi/bin:$PATH"',
        'export PIXI_HOME="$HOME/.pixi"',
      ]);
      expect(entry.shellPreview[0].file).toBe(join(home, '.bashrc'));
      expect(entry.shellPreview[0].lineNumber).toBe(3);
      expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe(BASHRC);
      expect(await env.exists(join(home, '.pixi'))).toBe(true);
    } finally {
      removeRoot(root);
    }
  });

  it('removes the lines with a backup after the installation is gone', async () => {
    const root = tempRoot('dss-shell-clean-');
    try {
      const { home, env } = shellFixture(root);
      const report = await scanPixi(env);
      const audit = await clean(report, {
        env,
        tier: 'moderate',
        dryRun: false,
        audit: false,
        removePixi: true,
        cleanShellConfig: true,
        backupDir: join(root, 'backups'),
        now: () => Date.now(),
      });
      const entry = audit.entries.find((e) => e.rule === 'pixi-install');
      expect(entry.status).toBe('removed');
      expect(await env.exists(join(home, '.pixi'))).toBe(false);

      const bashrc = join(home, '.bashrc');
      expect(readFileSync(bashrc, 'utf8')).toBe(
        '# ~/.bashrc\nexport EDITOR=vim\n'
      );
      expect(entry.shellEdits.length).toBe(1);
      expect(entry.shellEdits[0].file).toBe(bashrc);
      expect(entry.shellEdits[0].removed).toBe(3);
      expect(readFileSync(entry.shellEdits[0].backup, 'utf8')).toBe(BASHRC);
      expect(existsSync(entry.shellEdits[0].backup)).toBe(true);

      const text = formatAudit(audit);
      expect(text).toMatch(/Shell config cleaned:/);
      expect(text).toMatch(/backup: /);
      expect(text).toMatch(
        /start a new shell session so PATH changes take effect/
      );
    } finally {
      removeRoot(root);
    }
  });

  it('leaves shell config alone without the flag', async () => {
    const root = tempRoot('dss-shell-off-');
    try {
      const { home, env } = shellFixture(root);
      const report = await scanPixi(env);
      const audit = await clean(report, {
        env,
        tier: 'moderate',
        dryRun: false,
        audit: false,
        removePixi: true,
        backupDir: join(root, 'backups'),
        now: () => Date.now(),
      });
      const entry = audit.entries.find((e) => e.rule === 'pixi-install');
      expect(entry.status).toBe('removed');
      expect(entry.shellEdits).toBeUndefined();
      expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe(BASHRC);
    } finally {
      removeRoot(root);
    }
  });
});

describe('shell config cleanup for Homebrew', () => {
  it('cleans Homebrew shellenv lines from every config file', async () => {
    const root = tempRoot('dss-shell-brew-');
    try {
      const home = join(root, 'home');
      writeBlob(join(home, '.linuxbrew', 'bin', 'brew'), 4096);
      writeText(
        join(home, '.bashrc'),
        lines(
          'eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"',
          'export KEEP=1'
        )
      );
      writeText(
        join(home, '.config', 'fish', 'config.fish'),
        lines('fish_add_path /home/linuxbrew/.linuxbrew/bin', 'set -x KEEP 1')
      );
      age(root, DAY_MS);
      const env = fixtureEnv(root);
      env.currentHome = home;
      const report = await scan(
        scanInput(env, [], {
          scanners: ['global'],
          only: ['homebrew-prefix'],
        })
      );
      const audit = await clean(report, {
        env,
        tier: 'moderate',
        dryRun: false,
        audit: false,
        removeHomebrew: true,
        cleanShellConfig: true,
        backupDir: join(root, 'backups'),
        now: () => Date.now(),
      });
      const entry = audit.entries.find((e) => e.rule === 'homebrew-prefix');
      expect(entry.status).toBe('removed');
      expect(entry.shellEdits.map((edit) => edit.file).sort()).toEqual([
        join(home, '.bashrc'),
        join(home, '.config', 'fish', 'config.fish'),
      ]);
      expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe(
        'export KEEP=1\n'
      );
      expect(
        readFileSync(join(home, '.config', 'fish', 'config.fish'), 'utf8')
      ).toBe('set -x KEEP 1\n');
    } finally {
      removeRoot(root);
    }
  });
});
