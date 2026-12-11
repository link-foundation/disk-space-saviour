import { describe, it, expect } from 'test-anywhere';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { itUnless, sandboxed } from './helpers/skip.js';

const scriptPath = fileURLToPath(
  new URL('../scripts/check-package-manager.mjs', import.meta.url)
);
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = readFileSync('.bun-version', 'utf8').trim();
const workflow = readFileSync('.github/workflows/release.yml', 'utf8');

function guard(pkg, files = { 'bun.lock': '{}' }) {
  const root = path.join(
    tmpdir(),
    `pkg-mgr-${Math.random().toString(36).slice(2)}`
  );
  mkdirSync(root, { recursive: true });
  try {
    writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
    for (const [file, content] of Object.entries(files)) {
      writeFileSync(path.join(root, file), content);
    }
    return spawnSync(process.execPath, [scriptPath], {
      cwd: root,
      encoding: 'utf8',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('Bun-first package manager policy (#59)', () => {
  it('pins Bun once and retains explicit Node compatibility scripts', () => {
    expect(pkg.packageManager).toBe(`bun@${version}`);
    expect(pkg.devEngines.packageManager.name).toBe('bun');
    expect(pkg.scripts.test).toBe('bun test --timeout 30000');
    expect(pkg.scripts['test:node']).toContain('node --test');
    expect(pkg.scripts.check).toContain('bun run lint');
    expect(pkg.scripts['check:node']).not.toContain('bun');
    expect(pkg.engines.bun).toBe(`>=${version}`);
    expect(pkg.engines.node).toBe('>=20.0.0');
  });

  itUnless(sandboxed)(
    'accepts this repository including intentional npm/Deno locks',
    () => {
      const result = spawnSync(process.execPath, [scriptPath], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Package manager check passed');
      expect(result.stderr).toBe('');
    }
  );

  for (const [name, manifest, files, expected] of [
    ['undeclared manager', {}, {}, 'declares neither'],
    [
      'npm default',
      { packageManager: 'npm@11.0.0' },
      { 'bun.lock': '{}' },
      'requires "bun"',
    ],
    [
      'missing primary lock',
      { packageManager: `bun@${version}` },
      {},
      'bun.lock is required',
    ],
    [
      'conflicting declarations',
      {
        packageManager: `bun@${version}`,
        devEngines: { packageManager: { name: 'npm' } },
      },
      { 'bun.lock': '{}' },
      'must agree',
    ],
    [
      'conflicting version pin',
      { packageManager: 'bun@0.0.1' },
      { 'bun.lock': '{}', '.bun-version': version },
      'must match',
    ],
    [
      'foreign lock',
      { packageManager: `bun@${version}` },
      { 'bun.lock': '{}', 'yarn.lock': '{}' },
      'unexpected package-manager lockfiles',
    ],
    [
      'stale fallback lock',
      { name: 'fixture', version: '1.0.0', packageManager: `bun@${version}` },
      {
        'bun.lock': '{}',
        'package-lock.json':
          '{"packages":{"":{"name":"fixture","version":"0.0.0"}}}',
      },
      'metadata is stale',
    ],
  ]) {
    itUnless(sandboxed)(`rejects ${name}`, () => {
      const result = guard(manifest, files);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(expected);
    });
  }

  itUnless(sandboxed)(
    'accepts versioned or devEngines Bun declarations',
    () => {
      for (const manifest of [
        { packageManager: `bun@${version}` },
        { devEngines: { packageManager: { name: 'bun' } } },
      ]) {
        expect(guard(manifest).status).toBe(0);
      }
    }
  );

  it('guards the release before installation and runs Bun-only tests in CI', () => {
    const guard = workflow.indexOf(
      'Check package manager declaration and lockfiles'
    );
    expect(guard).toBeGreaterThan(-1);
    expect(
      workflow.indexOf('name: Install dependencies', guard)
    ).toBeGreaterThan(guard);
    expect(workflow).toContain('run: bun scripts/check-package-manager.mjs');
    expect(workflow).toContain('bun-version-file: .bun-version');
    expect(workflow).toContain('runtime: [bun]');
    expect(workflow).toContain('"Bun test suite" bun test --timeout 30000');
    expect(workflow).not.toContain('"Node.js test suite"');
    expect(workflow).not.toContain('deno test -A --parallel');
  });
});
