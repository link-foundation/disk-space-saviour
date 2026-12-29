#!/usr/bin/env node

/**
 * Fails the npm audit gate only on advisories an upgrade can fix.
 *
 * `npm audit --audit-level=high` also fails on advisories that no published
 * version fixes yet, which nobody can act on. This script runs the audit on
 * the lock file of the current directory and, for every high or critical
 * advisory, asks the registry whether a version newer than the installed one
 * lies outside the vulnerable range:
 * - fixable: printed as an error, exit code 1 (upgrade to that version);
 * - not fixable yet: printed as a warning, the gate passes.
 *
 * Usage (in the directory holding package-lock.json):
 *   bun scripts/audit-fixable.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BLOCKING = new Set(['high', 'critical']);

function npmJson(args) {
  try {
    const output = execFileSync('npm', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
    return output.trim() ? JSON.parse(output) : null;
  } catch (error) {
    // npm audit exits non-zero when it finds advisories; its stdout is the report.
    if (error.stdout?.trim()) {
      return JSON.parse(error.stdout);
    }
    return null;
  }
}

// npm reports an unmatched range as E404. A network failure or malformed
// reply cannot establish that a vulnerability has no available fix.
export function registryList(value) {
  if (
    value?.error?.code === 'E404' &&
    /No match found for version/i.test(value.error.summary)
  ) {
    return [];
  }
  const versions = Array.isArray(value) ? value : [value];
  if (
    !versions.length ||
    versions.some((version) => typeof version !== 'string' || !version.trim())
  ) {
    throw new Error('Cannot verify published versions from npm registry');
  }
  return versions;
}

/** `npm view <name>@<range> version --json`: the published versions in a range. */
export function registryVersions(name, range) {
  return registryList(
    npmJson(['view', `${name}@${range}`, 'version', '--json'])
  );
}

/**
 * Orders release versions (`major.minor.patch`, as range lookups return them;
 * the registry lists them in publish order, so a backport can follow a newer
 * major).
 */
export function compareVersions(left, right) {
  const parts = (version) => version.split(/[.+-]/).slice(0, 3).map(Number);
  const [a, b] = [parts(left), parts(right)];
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function auditEntries(report) {
  const entries = report?.vulnerabilities;
  if (
    report?.error ||
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries)
  ) {
    throw new Error('npm audit produced no valid vulnerabilities map');
  }
  const total = report.metadata?.vulnerabilities?.total;
  if (total !== undefined && total !== Object.keys(entries).length) {
    throw new Error('npm audit totals disagree with the vulnerabilities map');
  }
  return entries;
}

// npm's string references can form cycles. Walk backwards from concrete
// advisories so every package must lead to evidence, in linear time.
function validateAudit(report) {
  const entries = auditEntries(report);
  const dependents = new Map();
  const resolved = new Set();
  for (const [name, entry] of Object.entries(entries)) {
    if (!Array.isArray(entry?.via) || !entry.via.length) {
      throw new Error('npm audit vulnerability has no advisory evidence');
    }
    for (const via of entry.via) {
      if (typeof via === 'string' && Object.hasOwn(entries, via)) {
        if (!dependents.has(via)) {
          dependents.set(via, []);
        }
        dependents.get(via).push(name);
      } else {
        validateAdvisory(via);
        resolved.add(name);
      }
    }
  }
  for (const name of resolved) {
    for (const dependent of dependents.get(name) ?? []) {
      resolved.add(dependent);
    }
  }
  if (resolved.size !== Object.keys(entries).length) {
    throw new Error('npm audit contains unresolved advisory references');
  }
  return Object.values(entries);
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];

function validateAdvisory(via) {
  if (
    !SEVERITIES.includes(via?.severity) ||
    ![via.name, via.title, via.range].every(
      (value) => typeof value === 'string' && value.trim()
    ) ||
    !(
      (typeof via.url === 'string' && via.url.startsWith('https://')) ||
      Number.isInteger(via.source)
    )
  ) {
    throw new Error('npm audit vulnerability has invalid advisory evidence');
  }
}

/** Blocking advisories of an npm audit report, one per advisory and package. */
export function blockingAdvisories(report) {
  const advisories = new Map();
  for (const vulnerability of validateAudit(report)) {
    for (const via of vulnerability.via) {
      if (typeof via === 'object' && BLOCKING.has(via.severity)) {
        advisories.set(
          JSON.stringify([via.name, via.url || via.source, via.range]),
          via
        );
      }
    }
  }
  return [...advisories.values()];
}

/**
 * Counts of the advisories below the blocking severities, from the report
 * metadata, e.g. "8 moderate". Empty when there are none. These never fail
 * the gate, but a summary that names only high and critical advisories would
 * read as a clean audit.
 */
export function nonBlockingSummary(report) {
  const counts = report.metadata?.vulnerabilities ?? {};
  return ['moderate', 'low', 'info']
    .filter((severity) => counts[severity] > 0)
    .map((severity) => `${counts[severity]} ${severity}`)
    .join(', ');
}

/** Versions of a package the lock file installs. */
export function installedVersions(lock, name) {
  const suffix = `node_modules/${name}`;
  return [
    ...new Set(
      Object.entries(lock.packages ?? {})
        .filter(([path]) => path === suffix || path.endsWith(`/${suffix}`))
        .map(([, entry]) => entry.version)
    ),
  ];
}

/**
 * The closest version newer than every installed one that is outside the
 * advisory's vulnerable range (so an upgrade within the same major wins over
 * the latest release), or null when the registry has none yet.
 */
export function fixedVersion(
  advisory,
  installed,
  versionsIn = registryVersions
) {
  const [first = [], ...rest] = installed.map((version) =>
    versionsIn(advisory.name, `>${version}`)
  );
  const newer = first.filter((version) =>
    rest.every((versions) => versions.includes(version))
  );
  const vulnerable = new Set(versionsIn(advisory.name, advisory.range));
  return (
    newer
      .filter((version) => !vulnerable.has(version))
      .sort(compareVersions)[0] ?? null
  );
}

/** Splits blocking advisories into fixable and not yet fixable ones. */
export function classify(report, lock, versionsIn = registryVersions) {
  const fixable = [];
  const unfixable = [];
  for (const advisory of blockingAdvisories(report)) {
    const installed = installedVersions(lock, advisory.name);
    if (!installed.length || installed.some((version) => !version)) {
      throw new Error('Cannot verify installed versions for npm advisory');
    }
    const fix = fixedVersion(advisory, installed, versionsIn);
    (fix ? fixable : unfixable).push({ ...advisory, installed, fix });
  }
  return { fixable, unfixable };
}

function describe(advisory) {
  return `${advisory.name}@${advisory.installed.join(', ')} (${advisory.severity}, ${advisory.range}): ${advisory.title} ${advisory.url || advisory.source}`;
}

// The CLI consumes complete npm reports. Reject partial success responses
// before applying the advisory policy to the lock.
export function requireAuditSummary(report) {
  const counts = report?.metadata?.vulnerabilities;
  if (!Number.isInteger(counts?.total) || counts.total < 0) {
    throw new Error('npm audit produced no advisory total');
  }
  const entries = auditEntries(report);
  const actual = new Map(SEVERITIES.map((severity) => [severity, 0]));
  for (const entry of Object.values(entries)) {
    if (!actual.has(entry?.severity)) {
      throw new Error('npm audit produced an invalid package severity');
    }
    actual.set(entry.severity, actual.get(entry.severity) + 1);
  }
  for (const [severity, count] of actual) {
    if (counts[severity] !== count) {
      throw new Error('npm audit severity totals disagree with the report');
    }
  }
}

function main() {
  const report = npmJson(['audit', '--package-lock-only', '--json']);
  requireAuditSummary(report);
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const { fixable, unfixable } = classify(report, lock);
  for (const advisory of unfixable) {
    console.log(
      `::warning::No fixed release yet, not blocking: ${describe(advisory)}`
    );
  }
  for (const advisory of fixable) {
    console.log(
      `::error::Fixed in ${advisory.name}@${advisory.fix}, upgrade: ${describe(advisory)}`
    );
  }
  const lower = nonBlockingSummary(report);
  if (lower) {
    console.log(
      `::notice::Lower-severity advisories, not blocking: ${lower} (run npm audit for details)`
    );
  }
  console.log(
    `${fixable.length} fixable and ${unfixable.length} not yet fixable high or critical advisories`
  );
  process.exit(fixable.length > 0 ? 1 : 0);
}

const entry = process.argv[1];
if (
  entry &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
