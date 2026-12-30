/**
 * Option defaults and normalization shared by `scan()`, `clean()` and
 * `emergency()`. Sizes and durations accept numbers (bytes, milliseconds)
 * or strings (`512M`, `1h`).
 */

import { parseDuration, parsePercent, parseSize } from './units.js';

export const DEFAULTS = {
  roots: null,
  containerRoots: null,
  maxDepth: 6,
  staleAge: '1h',
  inactive: '30d',
  minSize: '1M',
  host: true,
  docker: null,
  dockerDepth: 3,
  containers: [],
  scanners: ['global', 'projects', 'versions', 'agents', 'system'],
  only: [],
  exclude: [],
  includeVolumes: false,
  removeStoppedContainers: false,
  investigationMaxAge: null,
  removeContainers: [],
  removeImages: [],
  allowDirtyRepos: false,
  allowDirtyContainers: [],
  ignoreUnreadable: false,
  noNative: false,
  journalKeep: '512M',
  tier: 'safe',
  yes: false,
  backupDir: null,
  auditDir: null,
  scanBudget: '10m',
  cacheDir: false,
  platformIndex: true,
  // null: size the worker pool to the physical core count.
  jobs: null,
};

function toBytes(value) {
  return typeof value === 'number' ? value : parseSize(value);
}

function toMs(value) {
  return typeof value === 'number' ? value : parseDuration(value);
}

function toList(value) {
  if (value === null || value === undefined || value === '') {
    return [];
  }
  return (Array.isArray(value) ? value : [value])
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function explicitAge(input) {
  return (
    input.explicitAge ??
    (input.olderThan !== undefined || input.staleAge !== undefined)
  );
}

function optionalList(value) {
  const entries = toList(value);
  return entries.length > 0 ? entries : null;
}

/**
 * Normalizes user options. `olderThan` is an alias of `staleAge`.
 * @param {object} [input]
 * @returns {object}
 */
export function resolveOptions(input = {}) {
  if (input.removeUnusedImages) {
    throw new Error(
      '--remove-unused-images is not supported: approve each image with --remove-image REF'
    );
  }
  const merged = { ...DEFAULTS };
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  if (merged.tempProjects) {
    if (merged.allDrives) {
      throw new Error('--temp-projects cannot be combined with --all-drives');
    }
    merged.scanners = ['projects'];
    merged.maxDepth = input.maxDepth ?? 12;
    if (
      !Number.isSafeInteger(Number(merged.maxDepth)) ||
      Number(merged.maxDepth) < 0
    ) {
      throw new Error('temporary project depth must be a non-negative integer');
    }
  }
  const staleAge = input.olderThan ?? merged.staleAge;
  const scanBudgetMs = toMs(merged.scanBudget);
  if (!Number.isFinite(scanBudgetMs) || scanBudgetMs <= 0) {
    throw new Error('scanBudget must be a positive finite duration');
  }
  const jobs = merged.jobs ?? null;
  if (jobs !== null && (!Number.isInteger(jobs) || jobs < 1)) {
    throw new Error('jobs must be an integer of at least 1');
  }
  return {
    ...merged,
    roots: optionalList(merged.roots),
    containerRoots: optionalList(merged.containerRoots),
    maxDepth: Number(merged.maxDepth),
    dockerDepth: Number(merged.dockerDepth),
    staleAge,
    explicitAge: explicitAge(input),
    enforceAge: toMs(staleAge) > 0,
    staleAgeMs: toMs(staleAge),
    inactiveMs: toMs(merged.inactive),
    investigationMaxAgeMs:
      merged.investigationMaxAge === null
        ? null
        : toMs(merged.investigationMaxAge),
    minSizeBytes: toBytes(merged.minSize),
    scanBudgetMs,
    jobs,
    journalKeepBytes: toBytes(merged.journalKeep),
    containerFilter: toList(merged.containers),
    allowDirtyContainers: toList(merged.allowDirtyContainers),
    removeContainers: toList(merged.removeContainers),
    removeImages: toList(merged.removeImages),
    scanners: toList(merged.scanners),
    only: toList(merged.only),
    exclude: toList(merged.exclude),
    now: merged.now ?? (() => Date.now()),
  };
}

/**
 * Parses an emergency goal: `free` (bytes to free, `20G`) and/or `until`
 * (target used percentage, `80%`).
 * @returns {{freeBytes: number|null, untilPercent: number|null}}
 */
export function resolveGoal({ free, until } = {}) {
  const goal = {
    freeBytes: free === undefined || free === null ? null : toBytes(free),
    untilPercent:
      until === undefined || until === null
        ? null
        : typeof until === 'number'
          ? until
          : parsePercent(until),
  };
  if (goal.freeBytes === null && goal.untilPercent === null) {
    throw new Error('emergency needs a goal: --free <size> or --until <N%>');
  }
  return goal;
}
