import path from 'node:path';
import { isWithin } from './paths.js';
import { DEFAULTS } from './options.js';
import { scanCoverageSummary } from './coverage.js';

/** A missing cleanup candidate is evidence only within the observed scope. */
export function describeBaseline(saved, now) {
  if (!saved) {
    return null;
  }
  const { report, file } = saved;
  const host = report.environments?.find((e) => e.id === 'host');
  const { recognized, ...scope } = host?.scope ?? {};
  const options = report.options ?? {};
  const filters = {};
  for (const key of [
    'only',
    'exclude',
    'scanners',
    'safeOnly',
    'minSizeBytes',
    'staleAge',
    'inactive',
    'maxDepth',
    'ignoreUnreadable',
    'host',
  ]) {
    filters[key] = options[key] ?? null;
  }
  const errors = (report.errors ?? []).filter(
    (e) => !e.env || e.env === 'host'
  );
  const ageMs = now - Date.parse(report.createdAt);
  const limitations = baselineLimits(
    host,
    report,
    recognized,
    scope.access,
    errors
  );
  limitations.push(...filterLimits(filters, ageMs));
  return {
    file,
    createdAt: report.createdAt ?? null,
    ageMs: Number.isFinite(ageMs) ? ageMs : null,
    filters,
    scope,
    status: host?.scanStatus ?? null,
    coverage: report.coverage ?? scanCoverageSummary(report),
    errors,
    limitations,
  };
}

export function evidenceLimit(scan, target, threshold, roots) {
  if (!scan?.limitations) {
    return 'no scan scope available';
  }
  if (scan.limitations.length) {
    return scan.limitations.join(', ');
  }
  if (scan.filters.minSizeBytes > threshold) {
    return 'baseline size filter exceeds gap threshold';
  }
  const walk = roots.find((root) => isWithin(target, root.path, path.posix));
  if (walk?.denied?.count || walk?.partial) {
    return 'usage walk incomplete';
  }
  return outsideScope(scan.scope, target);
}

function outsideScope(scope, target) {
  const searched = scope.roots?.some((root) => {
    if (
      root.status !== 'searched' ||
      !isWithin(target, root.path, path.posix)
    ) {
      return false;
    }
    return (
      path.posix.relative(root.path, target).split('/').length <= scope.maxDepth
    );
  });
  if (!searched) {
    return 'outside searched project roots or depth';
  }
  if (
    scope.prunedMounts?.some((m) => isWithin(target, m.path ?? m, path.posix))
  ) {
    return 'pruned mount';
  }
  if (
    scope.systemAccess === 'non-root' &&
    /^\/(?:var|etc|usr|private\/var|System)(?:\/|$)/.test(target)
  ) {
    return 'non-root system scope';
  }
  return null;
}

function baselineLimits(host, report, recognized, access, errors) {
  const limitations = [];
  if (!host || host.scanStatus !== 'complete' || report.aborted) {
    limitations.push('host scan missing or incomplete');
  }
  if (host?.scope?.savedSelection) {
    limitations.push('limited to saved cleanup selection');
  }
  if (!recognized) {
    limitations.push('baseline lacks kept-version evidence');
  }
  if (errors.length || access?.ignored?.length || access?.skippedPrivate) {
    limitations.push('host inspection failures or skipped directories');
  }

  return limitations;
}

function filterLimits(filters, ageMs) {
  const limitations = [];
  if (filters.only?.length || filters.exclude?.length || filters.safeOnly) {
    limitations.push('filtered rule or path selection');
  }
  if (!DEFAULTS.scanners.every((s) => filters.scanners?.includes(s))) {
    limitations.push('limited scanner selection');
  }

  if (!Number.isFinite(ageMs) || ageMs < 0) {
    limitations.push('invalid baseline timestamp');
  }

  return limitations;
}
