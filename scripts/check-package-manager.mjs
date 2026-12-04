#!/usr/bin/env bun

/** Enforce Bun-first declarations and intentional Node/Deno lockfile policy.
 * Dependency-free: release runs this guard before installing dependencies.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const errors = [];

// The npm lock is retained for reproducible fallback installs and audits.
function checkFallback(pkg, lock) {
  const metadata = lock.packages?.[''];
  if (
    !metadata ||
    metadata.name !== pkg.name ||
    metadata.version !== pkg.version ||
    ['dependencies', 'devDependencies', 'optionalDependencies'].some(
      (key) =>
        JSON.stringify(metadata[key] ?? {}) !== JSON.stringify(pkg[key] ?? {})
    )
  ) {
    errors.push(
      'package-lock.json metadata is stale; refresh the documented npm fallback lock'
    );
  }
}

function checkDeclaration(pkg) {
  const declared =
    pkg.packageManager?.split('@')[0] ?? pkg.devEngines?.packageManager?.name;
  if (!declared) {
    errors.push(
      'package.json declares neither "packageManager" nor "devEngines.packageManager"'
    );
  } else if (declared !== 'bun') {
    errors.push(
      'the default development and release flow requires "bun"; npm is a compatibility fallback'
    );
  }
  if (
    pkg.devEngines?.packageManager?.name &&
    pkg.devEngines.packageManager.name !== 'bun'
  ) {
    errors.push(
      'devEngines.packageManager must agree with the Bun declaration'
    );
  }
}

function check(directory) {
  const exists = (file) => existsSync(join(directory, file));
  const read = (file) => readFileSync(join(directory, file), 'utf8');
  try {
    const pkg = JSON.parse(read('package.json'));
    checkDeclaration(pkg);
    if (!exists('bun.lock')) {
      errors.push('bun.lock is required as the primary lockfile');
    }
    if (
      exists('.bun-version') &&
      pkg.packageManager !== `bun@${read('.bun-version').trim()}`
    ) {
      errors.push('packageManager must match the pinned .bun-version');
    }
    if (exists('package-lock.json')) {
      checkFallback(pkg, JSON.parse(read('package-lock.json')));
    }
    const foreign = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lockb'].filter(exists);
    if (foreign.length) {
      errors.push(
        `unexpected package-manager lockfiles: ${foreign.join(', ')}`
      );
    }
  } catch (error) {
    errors.push(
      `cannot validate ${directory} package metadata: ${error.message}`
    );
  }
}
check('.');
if (existsSync('examples/universal-app/package.json')) {
  check('examples/universal-app');
}
if (errors.length) {
  console.error(
    `Package manager declaration check failed:\n${errors.map((error) => `  - ${error}`).join('\n')}`
  );
  process.exitCode = 1;
} else {
  console.log(
    'Package manager check passed: Bun default, bun.lock primary; package-lock.json kept for npm fallback/audits; deno.lock kept by Deno for deno.json'
  );
}
