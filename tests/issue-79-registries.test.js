/**
 * apt registry diagnosis and repair (#79): consent-based uninstall and
 * cleanup depend on a working package registry. This suite covers the
 * read-only diagnosis (missing, disabled, orphaned sources and the packages
 * that depend on them), the repair plan (official regeneration, vendor
 * restores from verified definitions or an explicit backup, orphan removals),
 * the application with backups, root checks and an audit record, and the CLI
 * contract. Diagnosis never writes; applying needs root and explicit consent.
 */

import { readFileSync } from 'node:fs';

import { describe, it, expect } from 'test-anywhere';

import {
  applyRepair,
  diagnoseRegistries,
  inactiveStatus,
  isValidSourceContent,
  mapArch,
  officialSources,
  parseDebEntries,
  parseOsRelease,
  planRepair,
  registries,
  vendorOfFile,
} from '../src/registries.js';
import { runCli } from '../src/cli.js';
import { fakeIo } from './helpers/doubles.js';
import { removeRoot, tempRoot } from './helpers/fixtures.js';

const OS_RELEASE = 'ID=ubuntu\nVERSION_ID="22.04"\nVERSION_CODENAME=jammy\n';

const JAMMY_LINE =
  'deb http://archive.ubuntu.com/ubuntu jammy main restricted\n';

const DOCKER_LINE =
  'deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu jammy stable\n';

/**
 * POSIX path helpers: apt fixtures are POSIX-only, so the fixture must not use
 * the platform `path` module (Windows would derive `\etc\apt` directories and
 * never match the POSIX keys the registries module produces).
 */
function dirName(target) {
  const index = target.lastIndexOf('/');
  return index <= 0 ? '/' : target.slice(0, index);
}

function baseName(target) {
  const index = target.lastIndexOf('/');
  return index === -1 ? target : target.slice(index + 1);
}

function joinPath(...parts) {
  return parts.join('/').replace(/\/{2,}/g, '/');
}

/**
 * In-memory environment adapter: files are a flat path→content map and
 * directories are derived from file paths, so a missing directory simply has
 * no files under it. Commands are keyed by their joined argv.
 */
function fakeEnv({
  files = {},
  commands = {},
  home = null,
  root = false,
} = {}) {
  const contents = new Map(Object.entries(files));
  const dirs = new Set();
  for (const file of contents.keys()) {
    let parent = dirName(file);
    while (parent !== dirName(parent)) {
      dirs.add(parent);
      parent = dirName(parent);
    }
  }
  return {
    currentHome: home,
    isRoot: () => Promise.resolve(root),
    exists: (target) =>
      Promise.resolve(contents.has(target) || dirs.has(target)),
    readText: (target) =>
      Promise.resolve(contents.has(target) ? contents.get(target) : null),
    list: (dir) => {
      const entries = [];
      for (const [file] of contents) {
        if (dirName(file) === dir) {
          entries.push({
            name: baseName(file),
            path: file,
            type: 'file',
            mtimeMs: 0,
          });
        }
      }
      for (const child of dirs) {
        if (dirName(child) === dir) {
          entries.push({
            name: baseName(child),
            path: child,
            type: 'dir',
            mtimeMs: 0,
          });
        }
      }
      return Promise.resolve(entries);
    },
    run: (argv) =>
      Promise.resolve(
        commands[argv.join(' ')] ?? { code: 1, stdout: '', stderr: '' }
      ),
  };
}

/** An Ubuntu jammy fixture with official sources in place. */
function aptFixture(overrides = {}) {
  return fakeEnv({
    files: {
      '/etc/os-release': OS_RELEASE,
      '/etc/apt/sources.list': JAMMY_LINE,
      ...overrides.files,
    },
    commands: {
      'dpkg --print-architecture': { code: 0, stdout: 'amd64\n', stderr: '' },
      'dpkg -l': { code: 0, stdout: overrides.dpkg ?? '', stderr: '' },
      ...overrides.commands,
    },
    home: overrides.home,
    root: overrides.root,
  });
}

/** A system where every check passes: official list plus one healthy vendor. */
function healthyFixture() {
  return aptFixture({
    files: { '/etc/apt/sources.list.d/docker.list': DOCKER_LINE },
    dpkg: 'ii  docker-ce  27.5.1  amd64  Docker Core\n',
  });
}

/** File-system double for applyRepair: records mkdir/writeFile/rm calls. */
function fakeFileFs() {
  const files = new Map();
  const removed = [];
  return {
    files,
    removed,
    mkdir: () => Promise.resolve(),
    writeFile: (target, content) => {
      files.set(target, content);
      return Promise.resolve();
    },
    rm: (target) => {
      removed.push(target);
      files.delete(target);
      return Promise.resolve();
    },
  };
}

describe('parse helpers', () => {
  it('parses os-release fields and strips quotes', () => {
    expect(parseOsRelease(OS_RELEASE)).toEqual({
      id: 'ubuntu',
      codename: 'jammy',
      versionId: '22.04',
    });
  });

  it('maps machines to dpkg architectures', () => {
    expect(mapArch('x86_64')).toBe('amd64');
    expect(mapArch('aarch64')).toBe('arm64');
    expect(mapArch('riscv64')).toBe('riscv64');
  });

  it('recognises inactive source list suffixes', () => {
    expect(inactiveStatus('docker.list.save')).toBe('.save');
    expect(inactiveStatus('cuda.disabled')).toBe('.disabled');
    expect(inactiveStatus('pgdg.list~')).toBe('~');
    expect(inactiveStatus('docker.list')).toBe(null);
  });

  it('matches vendors through inactive suffixes', () => {
    expect(vendorOfFile('docker.list')).toBe('docker');
    expect(vendorOfFile('google-chrome.list.save')).toBe('google-chrome');
    expect(vendorOfFile('cuda-ubuntu2204.list')).toBe(null);
  });

  it('parses deb entries with bracket options', () => {
    expect(
      parseDebEntries(
        'deb [arch=amd64 signed-by=/usr/share/keyrings/chrome.gpg] https://dl.google.com/linux/chrome/deb stable main\n'
      )
    ).toEqual([
      { uri: 'https://dl.google.com/linux/chrome/deb', suite: 'stable' },
    ]);
  });

  it('accepts only source lines and comments as restorable content', () => {
    expect(
      isValidSourceContent(
        '# comment\ndeb http://archive.ubuntu.com/ubuntu jammy main\n'
      )
    ).toBe(true);
    expect(isValidSourceContent('sudo rm -rf /')).toBe(false);
  });

  it('renders official sources for the detected release', () => {
    const text = officialSources({ codename: 'jammy', arch: 'amd64' });
    expect(text).toContain(
      'deb [arch=amd64] http://archive.ubuntu.com/ubuntu jammy main restricted universe multiverse'
    );
    expect(text).toContain('jammy-security');
    expect(
      officialSources({ codename: 'noble', arch: 'arm64' }, 'http://m.local/u')
    ).toContain('deb [arch=arm64] http://m.local/u noble main');
  });
});

describe('diagnosis', () => {
  it('reports a missing sources directory', async () => {
    const report = await diagnoseRegistries(aptFixture());
    expect(
      report.findings.find((entry) => entry.kind === 'missing-sources-dir')
    ).toEqual({
      kind: 'missing-sources-dir',
      detail:
        '/etc/apt/sources.list.d does not exist; third-party lists cannot load',
    });
    expect(report.healthy).toBe(false);
  });

  it('reports a sources directory holding no active list', async () => {
    const report = await diagnoseRegistries(
      aptFixture({
        files: { '/etc/apt/sources.list.d/docker.list.save': DOCKER_LINE },
      })
    );
    expect(
      report.findings.some((finding) => finding.kind === 'empty-sources-dir')
    ).toBe(true);
  });

  it('reports disabled lists with their suffix', async () => {
    const report = await diagnoseRegistries(
      aptFixture({
        files: { '/etc/apt/sources.list.d/docker.list.disabled': DOCKER_LINE },
      })
    );
    expect(
      report.findings.find((entry) => entry.kind === 'disabled-list')
    ).toEqual({
      kind: 'disabled-list',
      detail:
        'docker.list.disabled is disabled (.disabled); its packages cannot refresh',
      path: '/etc/apt/sources.list.d/docker.list.disabled',
    });
  });

  it('reports a missing official source for a supported system', async () => {
    const report = await diagnoseRegistries(
      aptFixture({ files: { '/etc/apt/sources.list': '# emptied\n' } })
    );
    expect(
      report.findings.find((entry) => entry.kind === 'no-official-source')
    ).toEqual({
      kind: 'no-official-source',
      detail: '/etc/apt/sources.list has no usable deb lines for ubuntu',
    });
  });

  it('reports a wrong codename against ubuntu mirrors', async () => {
    const report = await diagnoseRegistries(
      aptFixture({
        files: {
          '/etc/apt/sources.list':
            'deb http://archive.ubuntu.com/ubuntu lunar main\n',
        },
      })
    );
    expect(
      report.findings.find((entry) => entry.kind === 'wrong-codename')
    ).toEqual({
      kind: 'wrong-codename',
      detail: 'sources.list uses suite lunar but this system is jammy',
      path: '/etc/apt/sources.list',
    });
  });

  it('reports vendor packages installed without an active list', async () => {
    const report = await diagnoseRegistries(
      aptFixture({ dpkg: 'ii  docker-ce  27.5.1  amd64  Docker Core\n' })
    );
    expect(
      report.findings.find((entry) => entry.kind === 'vendor-source-missing')
    ).toEqual({
      kind: 'vendor-source-missing',
      vendor: 'docker',
      detail:
        'docker packages are installed (docker-ce) but docker.list is missing or disabled',
    });
  });

  it('reports orphan repos when the vendor packages are gone', async () => {
    const report = await diagnoseRegistries(
      aptFixture({
        files: { '/etc/apt/sources.list.d/docker.list': DOCKER_LINE },
      })
    );
    expect(
      report.findings.find((entry) => entry.kind === 'orphan-repo')
    ).toEqual({
      kind: 'orphan-repo',
      vendor: 'docker',
      detail:
        'docker.list is active but none of its packages (docker-ce, docker-ce-cli, containerd.io, docker-buildx-plugin, docker-compose-plugin) are installed; the list and its key can be removed',
      path: '/etc/apt/sources.list.d/docker.list',
    });
  });

  it('points at home backup directories holding moved lists', async () => {
    const env = aptFixture({
      home: '/home/tester',
      files: {
        '/home/tester/apt-sources-backup/docker.list': DOCKER_LINE,
      },
    });
    const report = await diagnoseRegistries(env);
    expect(
      report.findings.find((entry) => entry.kind === 'backup-found')
    ).toEqual({
      kind: 'backup-found',
      detail:
        'source lists found in /home/tester/apt-sources-backup; restore them with --restore-from /home/tester/apt-sources-backup',
      path: '/home/tester/apt-sources-backup',
    });
  });

  it('reports a healthy system with no findings', async () => {
    const report = await diagnoseRegistries(healthyFixture());
    expect(report.findings).toEqual([]);
    expect(report.healthy).toBe(true);
    expect(report.system).toEqual({
      id: 'ubuntu',
      codename: 'jammy',
      versionId: '22.04',
      arch: 'amd64',
      supported: true,
    });
  });
});

describe('repair plan', () => {
  it('refuses to plan for unsupported systems', async () => {
    const env = aptFixture({
      files: { '/etc/os-release': 'ID=fedora\n' },
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report);
    expect(plan.writes).toEqual([]);
    expect(plan.notes.join(' ')).toMatch(/not Ubuntu or Debian/);
  });

  it('regenerates official sources for the detected release', async () => {
    const env = aptFixture({
      files: { '/etc/apt/sources.list': '# emptied\n' },
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report);
    expect(plan.writes.length).toBe(1);
    expect(plan.writes[0].path).toBe('/etc/apt/sources.list');
    expect(plan.writes[0].content).toContain(
      'deb [arch=amd64] http://archive.ubuntu.com/ubuntu jammy main restricted universe multiverse'
    );
    expect(plan.writes[0].reason).toMatch(/regenerate official sources/);
  });

  it('restores a vendor list when its keyring exists', async () => {
    const env = aptFixture({
      dpkg: 'ii  docker-ce  27.5.1  amd64  Docker Core\n',
      files: { '/etc/apt/keyrings/docker.asc': 'key material' },
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report);
    const docker = plan.writes.find((write) =>
      write.path.endsWith('docker.list')
    );
    expect(Boolean(docker)).toBe(true);
    expect(docker.path).toBe('/etc/apt/sources.list.d/docker.list');
    expect(docker.content).toBe(DOCKER_LINE.trimEnd());
  });

  it('skips a vendor restore when its keyring is missing', async () => {
    const env = aptFixture({
      dpkg: 'ii  docker-ce  27.5.1  amd64  Docker Core\n',
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report);
    expect(
      plan.writes.filter((write) => write.path.endsWith('docker.list')).length
    ).toBe(0);
    expect(plan.notes.join(' ')).toMatch(/docker keyring .* is missing/);
  });

  it('restores backup lists with valid content only', async () => {
    const env = aptFixture({
      files: {
        '/home/tester/apt-sources-backup/cuda.list':
          'deb https://cuda.example.com/ubuntu2204 jammy main\n',
        '/home/tester/apt-sources-backup/broken.list': 'sudo rm -rf /',
        '/home/tester/apt-sources-backup/notes.txt': 'rm -rf /',
      },
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report, {
      restoreFrom: '/home/tester/apt-sources-backup',
    });
    const paths = plan.writes.map((write) => write.path);
    expect(paths).toContain('/etc/apt/sources.list.d/cuda.list');
    expect(paths).not.toContain('/etc/apt/sources.list.d/broken.list');
    expect(paths).not.toContain('/etc/apt/sources.list.d/notes.txt');
    const cuda = plan.writes.find((write) => write.path.endsWith('cuda.list'));
    expect(cuda.reason).toMatch(/restore cuda.list from/);
  });

  it('removes orphan lists and their keyrings when asked', async () => {
    const env = aptFixture({
      files: {
        '/etc/apt/sources.list.d/docker.list': DOCKER_LINE,
        '/etc/apt/keyrings/docker.asc': 'key material',
      },
    });
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report, { removeOrphans: true });
    const paths = plan.removals.map((removal) => removal.path);
    expect(paths).toContain('/etc/apt/sources.list.d/docker.list');
    expect(paths).toContain('/etc/apt/keyrings/docker.asc');
  });
});

describe('apply', () => {
  it('refuses to apply without root', async () => {
    const env = aptFixture();
    const report = await diagnoseRegistries(env);
    const plan = await planRepair(env, report);
    const result = await applyRepair(env, plan);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/needs root/);
    expect(result.applied).toEqual([]);
  });

  it('backs up, writes, verifies and audits the repair', async () => {
    const auditDir = tempRoot('dss-apt-audit-');
    try {
      const env = aptFixture({
        files: { '/etc/apt/sources.list': '# emptied\n' },
        commands: {
          'apt-get update': { code: 0, stdout: 'Hit:1', stderr: '' },
        },
        root: true,
      });
      const report = await diagnoseRegistries(env);
      const plan = await planRepair(env, report);
      const fs = fakeFileFs();
      const result = await applyRepair(env, plan, {
        backupDir: '/tmp/dss-apt-backups',
        auditDir,
        fileFs: fs,
      });
      expect(result.ok).toBe(true);
      const written = fs.files.get('/etc/apt/sources.list');
      expect(written).toContain('jammy main restricted universe multiverse');
      expect(written.endsWith('\n')).toBe(true);
      expect(fs.files.get(joinPath(result.backupRoot, 'sources.list'))).toBe(
        '# emptied\n'
      );
      expect(result.auditFile).toMatch(/\.json$/);
      const audit = JSON.parse(readFileSync(result.auditFile, 'utf8'));
      expect(audit.command).toBe('registries');
      expect(audit.entries.some((entry) => entry.status === 'written')).toBe(
        true
      );
      expect(
        audit.entries.some(
          (entry) => entry.id === 'apt-get update' && entry.status === 'ok'
        )
      ).toBe(true);
    } finally {
      removeRoot(auditDir);
    }
  });

  it('backs up and removes orphan files', async () => {
    const auditDir = tempRoot('dss-apt-audit-');
    try {
      const env = aptFixture({
        files: {
          '/etc/apt/sources.list.d/docker.list': DOCKER_LINE,
          '/etc/apt/keyrings/docker.asc': 'key material',
        },
        commands: { 'apt-get update': { code: 0, stdout: '', stderr: '' } },
        root: true,
      });
      const report = await diagnoseRegistries(env);
      const plan = await planRepair(env, report, { removeOrphans: true });
      const fs = fakeFileFs();
      const result = await applyRepair(env, plan, {
        backupDir: '/tmp/dss-apt-backups',
        auditDir,
        fileFs: fs,
      });
      expect(result.ok).toBe(true);
      expect(fs.removed).toContain('/etc/apt/sources.list.d/docker.list');
      expect(fs.removed).toContain('/etc/apt/keyrings/docker.asc');
      expect(
        fs.files.get(joinPath(result.backupRoot, 'docker.list'))
      ).toContain('download.docker.com');
    } finally {
      removeRoot(auditDir);
    }
  });

  it('reports failure when apt-get update fails', async () => {
    const auditDir = tempRoot('dss-apt-audit-');
    try {
      const env = aptFixture({
        files: { '/etc/apt/sources.list': '# emptied\n' },
        commands: {
          'apt-get update': {
            code: 100,
            stdout: '',
            stderr: 'E: The list is empty',
          },
        },
        root: true,
      });
      const report = await diagnoseRegistries(env);
      const plan = await planRepair(env, report);
      const result = await applyRepair(env, plan, {
        backupDir: '/tmp/dss-apt-backups',
        auditDir,
        fileFs: fakeFileFs(),
      });
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/apt-get update failed/);
      expect(result.update.code).toBe(100);
    } finally {
      removeRoot(auditDir);
    }
  });
});

describe('registries', () => {
  it('diagnoses without planning unless asked', async () => {
    const report = await registries({ env: aptFixture() });
    expect(report.repair).toBeUndefined();
    expect(report.command).toBe('registries');
  });

  it('adds the plan with repair and the result with apply', async () => {
    const auditDir = tempRoot('dss-apt-audit-');
    try {
      const env = aptFixture({
        files: { '/etc/apt/sources.list': '# emptied\n' },
        commands: { 'apt-get update': { code: 0, stdout: '', stderr: '' } },
        root: true,
      });
      const report = await registries({
        env,
        repair: true,
        apply: true,
        backupDir: '/tmp/dss-apt-backups',
        auditDir,
        fileFs: fakeFileFs(),
      });
      expect(report.repair.writes.length).toBe(1);
      expect(report.repairResult.ok).toBe(true);
    } finally {
      removeRoot(auditDir);
    }
  });
});

describe('CLI', () => {
  it('rejects --yes without --repair', async () => {
    const io = fakeIo();
    const code = await runCli(['registries', '--yes'], {
      io,
      api: { registries: () => Promise.resolve({}) },
      env: {},
    });
    expect(code).toBe(2);
    expect(io.err.join('')).toMatch(/--yes needs --repair/);
  });

  it('prints the diagnosis and exits 0', async () => {
    const io = fakeIo();
    const calls = [];
    const api = {
      registries: (options) => {
        calls.push(options);
        return Promise.resolve({
          schema: 1,
          command: 'registries',
          healthy: true,
          findings: [],
        });
      },
    };
    expect(await runCli(['registries'], { io, api, env: {} })).toBe(0);
    expect(Boolean(calls[0].repair)).toBe(false);
    expect(Boolean(calls[0].apply)).toBe(false);
    expect(io.out.join('')).not.toBe('');
  });

  it('exits 1 when the repair fails', async () => {
    const io = fakeIo();
    const api = {
      registries: () =>
        Promise.resolve({
          schema: 1,
          command: 'registries',
          repairResult: {
            ok: false,
            reason: 'repairing apt sources needs root; run again with sudo',
          },
        }),
    };
    expect(
      await runCli(['registries', '--repair', '--yes'], { io, api, env: {} })
    ).toBe(1);
  });
});
