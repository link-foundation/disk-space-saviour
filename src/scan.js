import { scanCoverageSummary } from './coverage.js';
import { decisions } from './decisions.js';
import { protectedStorage } from './rules/agent-storage.js';
/**
 * `scan(options) → Report`: finds reclaimable space on the host and, through
 * Docker, inside running containers and nested daemons. Never deletes.
 */

import {
  discoverDrives,
  driveRoots,
  measureDrives,
  scanDrives,
  driveWarnings,
} from './drives.js';
import { ageRestriction, inheritWindow } from './activity.js';
import { formatBytes } from './units.js';
import {
  configureContainerHost,
  resetWritableLayers,
} from './docker/writable.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setInterval, clearInterval } from 'node:timers';
import { scanDocker } from './docker/scan.js';
import { LocalEnv } from './env/local.js';
import { configureScanPolicy } from './env/policy.js';
import { configureCacheRoots } from './env/cache-roots.js';
import { processInspection } from './env/inspection.js';
import {
  CONTAINER_ROOTS,
  finishScope,
  requestedRoots,
  resolveRoots,
  scanScope,
} from './env/roots.js';
import { checkSignal, environmentScope } from './env/scope.js';
import { inventoryAccounting } from './scanners/inventory.js';
import { block, tierTotals } from './items.js';
import { hostExecutor, trace } from './exec.js';
import { GitInspector } from './git.js';
import { LivenessProbe } from './liveness.js';
import { resolveOptions } from './options.js';
import { isWithin, matchesExcluded } from './paths.js';
import { scanAgents } from './scanners/agents.js';
import { GLOBAL_RULES, scanGlobal, targetedRules } from './scanners/global.js';
import { scanProjects } from './scanners/projects.js';
import { scanSystem } from './scanners/system.js';
import { scanVersions } from './scanners/versions.js';
import { VERSION_RULES } from './rules/versions.js';
import { readSwap } from './swap.js';
import {
  authenticateReport,
  authenticatedReport,
  saveScan,
  ScanIndex,
  scopeKey,
} from './scan-state.js';
import { PhaseTimer, timed } from './timings.js';

export const SCANNERS = {
  projects: scanProjects,
  global: scanGlobal,
  versions: scanVersions,
  agents: scanAgents,
  system: scanSystem,
};

export const REPORT_SCHEMA = 1;
const trustedReports = new WeakMap();
const reportEnvironments = new WeakMap();
export const scannedEnvironment = (report) => reportEnvironments.get(report);
const RESCAN_OPTIONS = new Set([
  'roots',
  'tempProjects',
  'allDrives',
  'containerRoots',
  'scanners',
  'safeOnly',
  'containers',
  'host',
  'docker',
  'dockerDepth',
  'maxDepth',
  'staleAge',
  'olderThan',
  'inactive',
  'minSize',
  'only',
  'exclude',
  'includeVolumes',
  'removeStoppedContainers',
  'investigationMaxAge',
  'removeContainers',
  'removeImages',
  'allowDirtyRepos',
  'allowDirtyContainers',
  'ignoreUnreadable',
  'noNative',
  'journalKeep',
  'env',
  'now',
  'signal',
  'scanBudget',
  'onScanProgress',
]);

function safetySnapshot(report) {
  return JSON.stringify(report);
}

/**
 * Content digest over everything but the derived `integrity` and
 * `authentication` fields. A report written by `scan` carries it so
 * `clean --report/--from` can skip the re-scan when the file was not edited;
 * an edited report fails the check and is revalidated.
 * @param {object} report
 */
export function reportIntegrity(report) {
  // Both fields are derived: `authentication` is added by scan-state and
  // `integrity` by this module. Excluding them keeps the digest stable no
  // matter which one is computed first.
  const { integrity, authentication, ...rest } = report;
  void integrity;
  void authentication;
  return `sha256:${createHash('sha256')
    .update(JSON.stringify(rest))
    .digest('hex')}`;
}

/** Whether `report.integrity` matches its current contents. */
export function hasValidIntegrity(report) {
  return (
    Boolean(report?.integrity) && report.integrity === reportIntegrity(report)
  );
}

export function sealReport(report) {
  if (!hasValidIntegrity(report)) {
    report.integrity = reportIntegrity(report);
  }
  trustedReports.set(report, safetySnapshot(report));
  return report;
}

function unchangedDiscoveryScope(report, input) {
  const original = resolveOptions(report.options);
  const overrides = Object.fromEntries(
    Object.entries(input).filter(
      ([name, value]) =>
        RESCAN_OPTIONS.has(name) && value !== undefined && value !== null
    )
  );
  return (
    scopeKey(original) ===
    scopeKey(resolveOptions({ ...original, ...overrides }))
  );
}

function reportRescanScope(saved, input, inspectionChanged) {
  const scope = Object.fromEntries(
    [
      'roots',
      'tempProjects',
      'allDrives',
      'containerRoots',
      'scanners',
      'safeOnly',
      'exclude',
      'containers',
      'host',
      'docker',
      'dockerDepth',
      'maxDepth',
      'ignoreUnreadable',
    ].map((name) => [name, saved.options?.[name]])
  );
  const window = inheritWindow(resolveOptions(), saved);
  if (window.explicitAge) {
    scope.staleAge = window.staleAgeMs;
  }
  if (inspectionChanged) {
    for (const name of [
      'only',
      'exclude',
      'minSize',
      'inactive',
      'noNative',
      'journalKeep',
    ]) {
      scope[name] = saved.options?.[name];
    }
    scope.ignoreUnreadable = Boolean(input.ignoreUnreadable);
    scope.env = scannedEnvironment(saved);
  }
  for (const [key, value] of Object.entries(input)) {
    if (RESCAN_OPTIONS.has(key) && value !== undefined && value !== null) {
      scope[key] = value;
    }
  }
  if (saved.options?.tempProjects) {
    scope.exclude = [
      ...new Set([...(saved.options.exclude ?? []), ...(input.exclude ?? [])]),
    ];
  }
  return scope;
}

/** Rebuild scanner-derived actions when a report came from JSON or changed. */
export async function revalidateReport(saved, input = {}) {
  saved = saved.report?.schema === REPORT_SCHEMA ? saved.report : saved;
  const inspectionChanged =
    Boolean(input.ignoreUnreadable) !==
    Boolean(saved.options?.ignoreUnreadable);
  if (!inspectionChanged) {
    if (trustedReports.get(saved) === safetySnapshot(saved)) {
      return saved;
    }
    if (
      unchangedDiscoveryScope(saved, input) &&
      (await authenticatedReport(
        saved,
        input.cacheDir,
        input.now?.() ?? Date.now()
      ))
    ) {
      return sealReport(saved);
    }
  }
  const current = await scan(
    reportRescanScope(saved, input, inspectionChanged)
  );
  for (const env of current.environments.filter((e) => e.chain?.length)) {
    const previous = saved.environments?.find((e) => e.id === env.id);
    if (
      env.chain.some(
        (link, i) =>
          link.containerId !== previous?.chain?.[i]?.containerId ||
          link.daemonId !==
            saved.docker?.containers?.find((c) => c.id === link.containerId)
              ?.daemon
      )
    ) {
      for (const item of current.items.filter((i) => i.env === env.id)) {
        block(item, 'Docker container or daemon ID changed since scan');
      }
    }
  }
  const selected = new Set((saved.items ?? []).map((item) => item.id));
  current.items = current.items.filter((item) => selected.has(item.id));
  // A broad re-scan intersected with saved IDs cannot prove a rule was
  // absent. Keep that restriction visible to usage and gap comparisons.
  for (const env of current.environments) {
    if (env.scope) {
      env.scope.savedSelection = true;
    }
  }
  current.coverage = scanCoverageSummary(current);
  current.totals = tierTotals(current.items);
  if (current.drives) {
    scanDrives(scannedEnvironment(current), current.drives, current.items);
  }
  return sealReport(current);
}

export { CONTAINER_ROOTS };

/**
 * Builds the scanner context of one environment.
 * @param {object} env environment adapter
 * @param {object} options resolved options
 * @param {{roots?: string[]|null}} [overrides]
 */
export async function environmentContext(env, options, overrides = {}) {
  if (options.tempProjects && env.platform === 'darwin') {
    options = {
      ...options,
      exclude: [
        ...options.exclude,
        ...options.exclude
          .filter((p) => /^\/tmp(?:\/|$)/.test(p))
          .map((p) => `/private${p}`),
      ],
    };
  }
  await configureScanPolicy(env, {
    ...options,
    roots: requestedRoots(env, options, overrides),
  });
  const liveness = new LivenessProbe(env, {
    staleAgeMs: options.staleAgeMs,
    inactiveMs: options.inactiveMs,
    now: options.now,
    ignoreUnreadable: options.ignoreUnreadable,
  });
  await liveness.refresh(true);
  const homes = await env.homeDirs();
  await configureCacheRoots(env, homes);
  const tmpDirs = await env.tmpDirs();
  const { roots, entries } = await resolveRoots(
    env,
    options,
    overrides,
    homes,
    tmpDirs
  );
  env.scanScope = scanScope(env, options, entries);
  env.scanScope.systemAccess = (await env.isRoot?.()) ? 'root' : 'non-root';
  return {
    env,
    git: new GitInspector(env),
    liveness,
    now: options.now(),
    options: { ...options, homes, tmpDirs, roots },
  };
}

/**
 * Runs every enabled scanner in one environment.
 * @param {object} env
 * @param {object} options resolved options
 * @param {{roots?: string[]|null, errors?: object[]}} [extra]
 * @returns {Promise<object[]>} items
 */
/** A run limited to global or version rules skips the other scanners. */
function selectedScanners(options) {
  if (options.tempProjects || !targetedRules(options.only)) {
    return options.scanners;
  }
  const rules = { global: GLOBAL_RULES, versions: VERSION_RULES };
  return options.scanners.filter(
    (name) => rules[name] && targetedRules(options.only, rules[name]).length > 0
  );
}

function abortExpiredBudget(controller, error) {
  if (error.name === 'ScanBudgetError') {
    trace('scan deadline reached', error.message);
    controller.abort(error);
  }
}

export async function scanEnvironment(env, options, extra = {}) {
  const errors = extra.errors ?? [];
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) {
    abort();
  }
  const started = Date.now(),
    deadline = started + options.scanBudgetMs;
  const timer = setTimeout(
    () => controller.abort(new Error('scan time budget exceeded')),
    options.scanBudgetMs
  );
  const found = new Map();
  const completed = new Set();
  let scanner = 'context';
  env.ruleProgress = null;
  const progress = () =>
    options.onScanProgress?.({
      env: env.id,
      scanner,
      ...env.ruleProgress,
      elapsedMs: Date.now() - started,
      items: found.size,
      candidates: found.size,
      filesSized: env.scanMetrics?.filesSized ?? 0,
      directoriesSized: env.scanMetrics?.directoriesSized ?? 0,
      indexHits: env.scanMetrics?.indexHits ?? 0,
      sizeCacheHits: env.scanMetrics?.sizeCacheHits ?? 0,
      status: env.scanStatus,
    });
  env.scanStatus = 'scanning';
  env.accessErrors = new Map();
  env.scanNotes = [];
  env.unreadableProcesses = [];
  env.probeHint = null;
  const interval = setInterval(progress, 5000);
  try {
    return await environmentScope(
      env,
      controller.signal,
      () => {
        progress();
        return scanEnvironmentScoped(
          env,
          options,
          { ...extra, errors, progress },
          found,
          completed,
          (name) => {
            scanner = name;
            progress();
          }
        );
      },
      deadline
    );
  } catch (error) {
    abortExpiredBudget(controller, error);
    env.scanStatus = options.signal?.aborted
      ? 'aborted'
      : controller.signal.aborted
        ? 'budget-exceeded'
        : 'error';
    errors.push({
      env: env.id,
      scanner,
      ...env.ruleProgress,
      message: error.message,
    });
    const items = [...found.values()];
    for (const item of items) {
      if (options.signal?.aborted || !completed.has(item.id)) {
        block(item, `scan incomplete: ${error.message}`);
      }
    }
    return items;
  } finally {
    finishScope(env, selectedScanners(options).includes('projects'));
    clearTimeout(timer);
    clearInterval(interval);
    options.signal?.removeEventListener('abort', abort);
    progress();
    await recordAccessReport(env, errors, options.ignoreUnreadable);
  }
}

/** Phase timings of an environment, started on its first scan. */
function environmentTimings(env) {
  env.timings ??= new PhaseTimer();
  return env.timings;
}

async function scanEnvironmentScoped(
  env,
  options,
  extra,
  found,
  completed,
  stage
) {
  const { errors } = extra;
  const context = await environmentTimings(env).measure('context', () =>
    environmentContext(env, options, extra)
  );
  context.timings = env.timings;
  context.emit = (item) => found.set(item.id, item);
  let stopped = false;
  const ready = async (items) => {
    await env.timings.measure('storage', () => attributeStorage(env, items));
    for (const item of items) {
      for (const target of item.paths) {
        block(item, env.scanPolicy.removalReason(target));
      }
      block(item, ageRestriction(item, options));
      block(item, protectedStorage(item));
      const configured = env.vars?.FORMAL_AI_CACHE_DIR;
      if (
        configured &&
        env.path.isAbsolute(configured) &&
        item.paths.some(
          (p) =>
            isWithin(p, configured, env.path) ||
            isWithin(configured, p, env.path)
        )
      ) {
        block(item, 'protected configured formal-ai storage');
      }
      item.scanner = context.scanner;
      completed.add(item.id);
    }
    if (
      env.kind === 'host' &&
      context.scanner === 'global' &&
      options.onScanPhase
    ) {
      const result = await options.onScanPhase(
        sealReport({
          schema: REPORT_SCHEMA,
          tool: 'disk-space-saviour',
          createdAt: new Date(options.now()).toISOString(),
          host: { env: env.id, label: env.label, platform: env.platform },
          options: reportOptions(options),
          environments: [envDescriptor(env, options)],
          items: filterItems(items, options, [], env.path),
          totals: tierTotals(items),
          errors: [],
          docker: null,
        })
      );
      stopped ||= result === false;
    }
    return !stopped;
  };
  context.ready = ready;
  let incomplete = false;
  const stages = selectedScanners(options).map((name) => ({
    name,
    scanner: SCANNERS[name],
  }));
  context.progress = extra.progress;
  for (const { name, scanner } of stages) {
    env.ruleProgress = null;
    context.deferGlobal =
      name === 'global'
        ? (resume) => stages.push({ name: 'global', scanner: resume })
        : null;
    checkSignal(env.signal);
    context.scanner = name;
    stage(name);

    if (!scanner) {
      throw new Error(
        `Unknown scanner: ${name} (expected ${Object.keys(SCANNERS).join(', ')})`
      );
    }
    const started = Date.now();
    const previous = new Set(found.keys());
    try {
      const entries = await env.timings.measure(`scanner:${name}`, () =>
        scanner(context)
      );
      for (const item of entries) {
        context.emit(item);
      }
      await ready(entries.filter((item) => !completed.has(item.id)));
    } catch (error) {
      if (error.name === 'ScanBudgetError') {
        throw error;
      }
      checkSignal(env.signal);
      incomplete = true;
      for (const [id, item] of found) {
        if (![previous, completed].some((set) => set.has(id))) {
          block(item, `scan incomplete: ${error.message}`);
        }
      }
      errors.push({ env: env.id, scanner: name, message: error.message });
    }
    trace('scanner', name, 'in', env.id, `${Date.now() - started}ms`);
    if (stopped) {
      env.scanStatus = 'goal-reached';
      return [...found.values()];
    }
  }
  stage('storage');
  const items = [...found.values()];
  for (const item of items) {
    for (const target of item.paths) {
      block(item, env.scanPolicy.removalReason(target));
    }
  }
  env.scanStatus = incomplete ? 'error' : 'complete';
  return items;
}

/** Report errors and notes for paths the scan could not inspect. */
function accessErrorReport(env) {
  if (env.accessErrorReport) {
    return env.accessErrorReport();
  }
  const errors = env.accessErrorMessages
    ? env.accessErrorMessages()
    : [...(env.accessErrors?.values() ?? [])];
  return Promise.resolve(errors).then((messages) => ({
    errors: messages,
    notes: [],
  }));
}

async function recordAccessReport(env, errors, ignoreUnreadable) {
  const access = await accessErrorReport(env);
  const ignored = [];
  if (env.scanScope) {
    env.scanScope.access = {
      skippedPrivate: env.skippedPrivate ?? 0,
      ignored,
      rules: [
        ...new Set(
          [...(env.accessErrors?.values() ?? [])].flatMap((e) => e.rules ?? [])
        ),
      ],
    };
  }
  for (const error of access.errors) {
    if (ignoreUnreadable && ['EACCES', 'EPERM'].includes(error.code)) {
      ignored.push({ code: error.code, category: error.category });
      env.scanNotes.push(error.message);
      continue;
    }
    errors.push({
      env: env.id,
      scanner: 'filesystem',
      ...(typeof error === 'string' ? { message: error } : error),
    });
  }
  for (const message of access.notes) {
    env.scanNotes?.push(message);
  }
}

export async function attributeStorage(env, items) {
  if (env.writableLayer) {
    const usages = await env.usageMany([
      ...new Set(items.flatMap((item) => item.paths)),
    ]);
    for (const item of items.filter((entry) => entry.paths.length > 0)) {
      const measured = item.paths
        .map((target) => usages.get(target))
        .filter(Boolean);
      item.bytes = item.sharingUncertain
        ? 0
        : measured.reduce((sum, usage) => sum + usage.bytes, 0);
      item.totalBytes = measured.reduce(
        (sum, usage) => sum + (usage.totalBytes ?? usage.bytes),
        0
      );
      item.imageBytes = measured.reduce(
        (sum, usage) => sum + (usage.imageBytes ?? 0),
        0
      );
      item.imageRef =
        measured.find((usage) => usage.imageRef)?.imageRef ?? null;
      item.totalSizeUnknown =
        measured.length !== item.paths.length ||
        measured.some(
          (usage) =>
            usage.errors || !Number.isFinite(usage.totalBytes ?? usage.bytes)
        );
      item.sizeUnknown =
        item.totalSizeUnknown || measured.some((usage) => usage.sizeUnknown);
      if (item.sizeUnknown) {
        item.writableDescendants = measured.flatMap(
          (u) => u.writableDescendants ?? []
        );
        item.provenBytes = measured.reduce(
          (n, u) => n + (u.provenBytes ?? 0),
          0
        );
        item.bytes = 0;
        item.layerReason =
          measured.find((u) => u.layerReason)?.layerReason ??
          env.writableLayer.reason ??
          'incomplete writable-layer measurement';
        block(item, `writable-layer size unknown: ${item.layerReason}`);
      }
      if (!item.sizeUnknown && item.bytes === 0 && item.imageBytes > 0) {
        block(
          item,
          'all bytes are in the image layer; remove the stopped container and its unused image after the task completes, or rebuild without caches'
        );
      }
    }
  }
}

/**
 * Container ids of the container dss itself runs in (from mount sources
 * such as `/var/lib/docker/containers/<id>/hostname`).
 * @returns {Promise<string[]>}
 */
export async function selfContainerIds(env) {
  if (env.platform !== 'linux' || typeof env.readText !== 'function') {
    return [];
  }
  const ids = new Set();
  const pattern = /(?:containers\/|docker[-/])([0-9a-f]{64})/g;
  const cgroup =
    (await env.readText('/proc/self/cgroup').catch(() => null)) ?? '';
  for (const match of cgroup.matchAll(pattern)) {
    ids.add(match[1]);
  }
  const mounts =
    (await env.readText('/proc/self/mountinfo').catch(() => null)) ?? '';
  for (const line of mounts.split('\n')) {
    const mountpoint = line.split(' ')[4];
    if (
      !['/etc/hostname', '/etc/hosts', '/etc/resolv.conf'].includes(mountpoint)
    ) {
      continue;
    }
    for (const match of line.matchAll(pattern)) {
      ids.add(match[1]);
    }
  }
  return [...ids];
}

/**
 * `only` entries name an ecosystem, rule, kind or item id, or a path or
 * glob: an item matches it when each of its paths lies inside the path, or
 * the path or one of its ancestors matches the glob.
 */
function matchesOnly(item, only, pathApi = path) {
  return (
    only.length === 0 ||
    only.some(
      (entry) =>
        [item.ecosystem, item.rule, item.kind, item.id].includes(entry) ||
        insideOnlyPath(item, entry, pathApi)
    )
  );
}

function insideOnlyPath(item, entry, pathApi) {
  const glob = /[*?[]/.test(entry);
  if (!glob && !pathApi.isAbsolute(entry) && !path.win32.isAbsolute(entry)) {
    return false;
  }
  return (
    item.paths?.length > 0 &&
    item.paths.every((target) =>
      glob
        ? matchesExcluded(target, [entry], pathApi)
        : isWithin(target, entry, pathApi)
    )
  );
}

function excluded(item, exclude, pathApi) {
  return item.paths.some(
    (target) =>
      matchesExcluded(target, exclude, pathApi) ||
      exclude.some(
        (pattern) =>
          !/[*?[]/.test(pattern) && isWithin(pattern, target, pathApi)
      )
  );
}

function underDaemonRoot(item, daemons, pathApi) {
  return daemons.some(
    (daemon) =>
      daemon.env === item.env &&
      daemon.rootDir &&
      item.action?.type === 'remove' &&
      item.paths.some(
        (target) =>
          isWithin(target, daemon.rootDir, pathApi) ||
          isWithin(daemon.rootDir, target, pathApi)
      )
  );
}

/**
 * Applies `only`, `exclude` and `minSize`, and drops paths owned by a
 * Docker daemon (those are reclaimed through Docker only).
 */
export function filterItems(items, options, daemons = [], pathApi) {
  return items.filter(
    (item) =>
      (item.bytes >= options.minSizeBytes ||
        item.cacheBytes >= options.minSizeBytes ||
        (item.sizeUnknown &&
          (item.totalSizeUnknown ||
            !Number.isFinite(item.totalBytes) ||
            item.totalBytes >= options.minSizeBytes)) ||
        item.imageBytes >= options.minSizeBytes ||
        item.container?.pinnedImage?.bytes >= options.minSizeBytes) &&
      (!options.safeOnly || item.tier === 'safe') &&
      matchesOnly(item, options.only, pathApi) &&
      !excluded(item, options.exclude, pathApi) &&
      !underDaemonRoot(item, daemons, pathApi)
  );
}

/**
 * Known app clones with unverified exclusive allocation. They contribute
 * zero reclaimable bytes; du still counts their shared extents in full.
 */
function sharedItems(items, options, pathApi) {
  return filterItems(
    items.filter((item) => item.sharedWith || item.sharingUncertain),
    { ...options, minSizeBytes: 0 },
    [],
    pathApi
  ).map((item) => ({
    rule: item.rule,
    path: item.path,
    apparentBytes: item.apparentBytes,
    sharedWith: item.sharedWith,
    sharingUncertain: item.sharingUncertain,
  }));
}

function envDescriptor(env, options) {
  return {
    id: env.id,
    label: env.label,
    kind: env.kind,
    depth: 0,
    chain: [],
    ...processInspection(env, options),
    scanStatus: env.scanStatus ?? null,
    scope: env.scanScope ?? null,
    layerSource: env.writableLayer?.source ?? null,
    layerReason: env.writableLayer?.reason ?? null,
    jobs: env.jobs ?? null,
    timings: env.timings?.toJSON() ?? [],
  };
}

async function withDisk(env, descriptor, options) {
  const target = env.platform === 'win32' ? env.currentHome : '/';
  const disk = await env.diskUsage(target).catch(() => null);
  return {
    ...descriptor,
    disk: disk ? { path: target, ...disk } : null,
    swap: await readSwap(env, {
      stateDir: options.cacheDir,
      disk,
      now: options.now?.(),
    }),
  };
}

/**
 * Scans one running container found by the Docker walk (any depth). Roots
 * come from `containerRoots`/`roots` via environmentContext, never from the
 * host's resolved defaults.
 */
export function containerScanner(options, errors) {
  return (inner) => scanEnvironment(inner, options, { errors });
}

/** Docker is installed but its daemon is down, so its data went unread. */
async function noteDockerNotInspected(env, options) {
  if (!(await env.which('docker'))) {
    return;
  }
  const homes = options.homes ?? (await env.homeDirs());
  const images = await Promise.all(
    homes.map((home) =>
      env.usage(
        env.path.join(
          home,
          'Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw'
        )
      )
    )
  );
  const bytes = images.reduce((sum, usage) => sum + (usage?.bytes ?? 0), 0);
  const size = bytes > 0 ? ` (its disk image holds ${formatBytes(bytes)})` : '';
  env.scanNotes?.push(
    `Docker was not inspected${size}: its daemon is not reachable. Start Docker and rerun to include it.`
  );
}

async function dockerSection(env, options, errors) {
  if (options.docker === false) {
    return null;
  }
  const hostRecord = {
    env,
    executor: env.executor ?? hostExecutor(),
    chain: [],
  };
  try {
    const result = await scanDocker(
      hostRecord,
      { ...options, selfContainerIds: await selfContainerIds(env) },
      containerScanner(options, errors)
    );
    errors.push(...result.errors);
    if (options.docker !== true && result.daemons.length === 0) {
      await noteDockerNotInspected(env, options);
    }
    if (options.docker === true && result.daemons.length === 0) {
      errors.push({
        env: env.id,
        scanner: 'docker',
        message: 'no reachable Docker daemon',
      });
    }
    return result;
  } catch (error) {
    errors.push({ env: env.id, scanner: 'docker', message: error.message });
    return null;
  }
}

/**
 * Scans and returns a report. Nothing is modified.
 * @param {object} [input] options, see ./options.js; `host: false` skips the
 *   host file system (Docker only); `env` injects the host environment
 *   adapter (tests).
 * @returns {Promise<object>} report
 */
function blockMountedHostItems(items, mounts, pathApi) {
  for (const item of items) {
    if (item.action?.type !== 'remove') {
      continue;
    }
    for (const mount of mounts) {
      if (mount.env && item.env !== mount.env) {
        continue;
      }
      if (
        item.paths.some(
          (target) =>
            isWithin(target, mount.source, pathApi) ||
            isWithin(mount.source, target, pathApi)
        )
      ) {
        block(item, `bind-mounted by running container ${mount.containerId}`);
      }
    }
  }
}

export async function scan(input = {}) {
  const env = input.env ?? new LocalEnv();
  try {
    return await environmentScope(env, input.signal, () =>
      scanScoped({ ...input, env })
    );
  } catch (error) {
    if (!input.signal?.aborted) {
      throw error;
    }
    env.scanStatus = 'aborted';
    const options = resolveOptions(input);
    return buildReport({
      options,
      env,
      items: [],
      environments: [envDescriptor(env, options)],
      docker: null,
      errors: [{ env: env.id, scanner: 'context', message: error.message }],
      startedAt: options.now(),
    });
  }
}

// An explicit project root can rediscover a fixed profile leaf. Keep one
// action and report just the residual state beside separately measured caches.
function profileAccounting(items, path) {
  const seen = new Set();
  const states = items.filter(
    (item) => item.rule === 'package-registry-manager-state'
  );
  return items.filter((item) => {
    if (!item.checks?.profilePaths) {
      return true;
    }
    const key = JSON.stringify([item.env, item.path]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    for (const state of states) {
      if (item.env === state.env && isWithin(item.path, state.path, path)) {
        state.bytes = Math.max(0, state.bytes - item.bytes);
      }
    }
    return true;
  });
}

async function scanScoped(input) {
  const options = resolveOptions(input);
  const env = input.env ?? new LocalEnv();
  if (options.jobs !== null) {
    env.jobs = options.jobs;
  }
  const startedAt = options.now();
  const errors = [];
  env.scanMetrics = {
    filesSized: 0,
    directoriesSized: 0,
    indexHits: 0,
    sizeCacheHits: 0,
  };
  env.scanIndex = new ScanIndex(options.cacheDir);
  env.platformIndex = options.platformIndex;
  await env.scanIndex.load();
  resetWritableLayers(env.executor);
  env.writableLayer = null;
  env.scanPolicy = null;
  env.scanNotes = [];
  env.timings = new PhaseTimer();
  await configureScanPolicy(env, options);
  await configureContainerHost(
    env,
    options.docker === false ? [] : await selfContainerIds(env),
    options
  );
  const drives = [];
  let hostItems = [];
  if (options.host !== false) {
    drives.push(...(await discoverDrives(env)));
    hostItems = await scanEnvironment(env, options, {
      roots: driveRoots(options, drives),
      errors,
    });
  }
  const docker =
    env.scanStatus === 'goal-reached'
      ? null
      : await timed(env.timings, 'docker', () =>
          dockerSection(env, options, errors)
        );
  blockMountedHostItems(hostItems, docker?.bindMounts ?? [], env.path);
  blockMountedHostItems(
    docker?.items ?? [],
    docker?.bindMounts ?? [],
    path.posix
  );
  let items = filterItems(
    [...hostItems, ...(docker?.items ?? [])],
    options,
    docker?.daemons ?? [],
    env.path
  );
  items.forEach((item) => block(item, ageRestriction(item, options)));
  items = profileAccounting(items, env.path);
  inventoryAccounting(items, env.path);
  const shared = sharedItems(hostItems, options, env.path);
  const environments = [envDescriptor(env, options)];
  for (const inner of docker?.environments ?? []) {
    environments.push(inner);
  }
  environments[0] = await timed(env.timings, 'disk', () =>
    withDisk(env, environments[0], options)
  );
  await measureDrives(env, drives);
  scanDrives(env, drives, items);
  environments[0].timings = env.timings.toJSON();
  const report = buildReport({
    options,
    env,
    items,
    shared,
    drives,
    environments,
    docker,
    errors,
    startedAt,
  });
  reportEnvironments.set(report, env);
  await env.scanIndex.save();
  await authenticateReport(report, options.cacheDir);
  sealReport(report);
  await saveScan(report, options.cacheDir);
  return report;
}

function reportOptions(options) {
  const serializable = { ...options };
  delete serializable.now;
  delete serializable.env;
  delete serializable.signal;
  delete serializable.onScanProgress;
  delete serializable.onScanPhase;
  return serializable;
}

/**
 * Assembles the JSON-serializable report.
 */
export function buildReport({
  options,
  env,
  items,
  drives,
  shared = [],
  environments,
  docker,
  errors,
  startedAt,
}) {
  return sealReport({
    schema: REPORT_SCHEMA,
    tool: 'disk-space-saviour',
    createdAt: new Date(options.now()).toISOString(),
    durationMs: options.now() - startedAt,
    ruleSummary: decisions({ items, environments, notes: env.scanNotes }).rules,
    coverage: scanCoverageSummary({ environments, errors, docker, items }),
    aborted: Boolean(options.signal?.aborted),
    host: { env: env.id, label: env.label, platform: env.platform },
    options: reportOptions(options),
    environments,
    items,
    shared,
    ...(drives && options.host !== false
      ? { drives, driveWarnings: driveWarnings(drives, options, 'scan') }
      : {}),
    notes: env.scanNotes ?? [],
    totals: tierTotals(items),
    docker: docker
      ? {
          daemons: docker.daemons,
          bindMounts: docker.bindMounts,
          containers: docker.containers,
          skipped: docker.skipped,
          hints: docker.hints,
          volumes: docker.volumes,
        }
      : null,
    errors,
  });
}
