import {
  INVENTORY_RULES,
  inventoryMatch,
  inventoryBlockers,
} from './inventory.js';
import { updateBlocker } from './update-safety.js';
import {
  MAC_STORAGE_RULES,
  macDescription,
  withinLibrary,
} from '../rules/mac-storage.js';
import {
  profileChecks,
  restrictedProfile,
  verifiedProfile,
} from './profile-caches.js';
import { unknownAge } from '../activity.js';
import { checkSignal, scanItems } from '../env/scope.js';
/**
 * Global per-user caches (ecosystem download and compilation caches, IDE and
 * browser caches), system package caches, and leftovers in temporary
 * directories. See ../rules/ecosystems.js, ../rules/other.js and
 * ../rules/downloads.js.
 */

import { itemSize } from '../env/hardlinks.js';
import { AGENT_STORAGE_RULES, storageRule } from '../rules/agent-storage.js';
import { CACHE_RULES } from '../rules/ecosystems.js';
import { OTHER_RULES, TEMP_CLONE_RULES } from '../rules/other.js';
import { APP_RULES, expandChromiumCaches } from '../rules/apps.js';
import { INSTALLED_RULES } from '../rules/installed.js';
import { MANAGER_RULES } from '../rules/managers.js';
import { VERSION_RULES, compareVersions } from '../rules/versions.js';
import { block, makeItem } from '../items.js';
import {
  expandGlobPaths,
  expandRulePath,
  isWithin,
  matchesGlob,
} from '../paths.js';
import { olderThan, scanTimeBusy, resolvePaths } from './common.js';
import { configuredPattern } from '../env/cache-roots.js';
import { TOOLCHAIN_CACHE_RULES } from '../rules/toolchains.js';
import { DOWNLOAD_RULES } from '../rules/downloads.js';
import { timed } from '../timings.js';
import { appCloneDetails } from './app-clones.js';
import { gitDirectories } from '../git.js';
import { networkRemotes } from '../git-remote.js';
import { playwrightBlocker } from '../playwright-registry.js';
import { obsoleteExtensionPaths } from '../obsolete-extensions.js';
import { vscodeUsesExtensions } from '../vscode.js';

export const GLOBAL_RULES = [
  ...CACHE_RULES,
  ...expandChromiumCaches(OTHER_RULES),
  ...APP_RULES,
  ...INSTALLED_RULES,
  ...MANAGER_RULES,
  ...TOOLCHAIN_CACHE_RULES,
  ...DOWNLOAD_RULES,
  ...MAC_STORAGE_RULES,
  ...AGENT_STORAGE_RULES,
  ...INVENTORY_RULES,
  ...TEMP_CLONE_RULES,
];

function scopeBases(rule, homes, tmpDirs) {
  const scope = rule.scope ?? 'home';
  if (scope === 'tmp') {
    return tmpDirs.map((tmp) => ({ home: null, tmp }));
  }
  if (scope === 'system') {
    return [{ home: null, tmp: null }];
  }
  return homes.map((home) => ({ home, tmp: null }));
}

function rulePatterns(env, rule, base) {
  const patterns = [];
  for (const pattern of rule.paths) {
    if (pattern.includes('{GEM_PATH}')) {
      if (base.home === env.currentHome) {
        for (const root of (env.vars.GEM_PATH ?? '').split(
          env.platform === 'win32' ? ';' : ':'
        )) {
          if (env.path.isAbsolute(root)) {
            patterns.push(pattern.replace('{GEM_PATH}', root));
          }
        }
      }
      continue;
    }
    const usesVars = /\{(?!TMP\})[A-Z_]+\}/.test(pattern);
    if (usesVars && base.home !== env.currentHome) {
      continue;
    }
    const expanded = expandRulePath(
      rule.id === 'formal-ai-cache'
        ? pattern
        : configuredPattern(env, base.home, pattern),
      {
        home: base.home ?? '/',
        vars: { ...env.vars, TMP: base.tmp ?? undefined },
        pathApi: env.path,
      }
    );
    if (
      rule.id === 'formal-ai-cache' &&
      usesVars &&
      (!expanded ||
        !env.path.isAbsolute(expanded) ||
        env.path.dirname(expanded) === env.path.parse(expanded).root)
    ) {
      continue;
    }
    if (expanded) {
      patterns.push(expanded);
    }
  }
  return patterns;
}

/**
 * The tool's own clean command, when it can run for this cache.
 * @returns {Promise<{action: object|null, blocker: string|null}>}
 */
async function nativeAction(context, rule, base, paths) {
  const { env, options } = context;
  if (rule.reportOnly) {
    return { action: null, blocker: rule.reason };
  }
  const native = rule.native;
  const removal = { type: 'remove', paths };
  if (!native || options.noNative || (options.enforceAge && !native.required)) {
    return { action: removal, blocker: null };
  }
  const init = native.init
    ? expandRulePath(configuredPattern(env, base.home, native.init), {
        home: base.home,
        pathApi: env.path,
      })
    : null;
  const nativeRoot = native.cacheRoot
    ? expandRulePath(configuredPattern(env, base.home, native.cacheRoot), {
        home: base.home,
        pathApi: env.path,
      })
    : null;
  const usable = await nativeUsable(env, rule, base, paths, nativeRoot, init);
  if (usable) {
    return {
      action: {
        type: 'command',
        argv: init
          ? [native.tool, '-c', `. "$1" && ${native.command}`, 'dss', init]
          : native.argv,
        measure: paths,
      },
      blocker: null,
    };
  }
  if (native.required) {
    return {
      action: null,
      blocker: `only \`${native.argv.join(' ')}\` can clean this safely, and it is unavailable`,
    };
  }
  return { action: removal, blocker: null };
}

async function nativeUsable(env, rule, base, paths, root, init) {
  return (
    (rule.scope === 'system' || base.home === env.currentHome) &&
    (await env.which(rule.native.tool)) &&
    (!rule.native.root || (await env.isRoot())) &&
    (!root || paths.every((target) => isWithin(target, root, env.path))) &&
    (!init || (await env.exists(init)))
  );
}

/**
 * Paths a rule cannot name with a glob, such as the extension directories
 * listed in an editor's `.obsolete` marker.
 * @returns {Promise<string[]>}
 */
function discoveredPaths(context, rule, base) {
  if (
    rule.discover !== 'obsolete-extensions' &&
    rule.discover !== 'vscode-leftover' &&
    rule.discover !== 'toolbox-apps'
  ) {
    return Promise.resolve([]);
  }
  const { env } = context;
  const roots = (rule.roots ?? [])
    .map((pattern) =>
      expandRulePath(configuredPattern(env, base.home, pattern), {
        home: base.home,
        pathApi: env.path,
      })
    )
    .filter(Boolean);
  if (rule.discover === 'vscode-leftover') {
    return leftBehindVscodeRoots(env, base.home, roots);
  }
  if (rule.discover === 'toolbox-apps') {
    return toolboxAppRoots(env, roots);
  }
  return obsoleteExtensionPaths(env, roots);
}

/**
 * Product directories under a Toolbox `apps` root that hold at least one
 * build with a `product-info.json` manifest. The manifest is the ownership
 * marker: a stray or half-deleted directory without one is never reported
 * as an installed product.
 * @param {object} env environment adapter
 * @param {string[]} roots expanded `apps` roots
 * @returns {Promise<string[]>}
 */
async function toolboxAppRoots(env, roots) {
  const existing = [];
  for (const root of roots) {
    for (const product of await env.list(root)) {
      if (
        product.type === 'dir' &&
        (await hasBuildManifest(env, product.path))
      ) {
        existing.push(product.path);
      }
    }
  }
  return existing;
}

/**
 * Whether a product directory holds a build manifest within three levels
 * (`apps/<Product>/<channel>/<build>/product-info.json`).
 * @param {object} env environment adapter
 * @param {string} dir product directory
 * @param {number} depth levels already descended
 * @returns {Promise<boolean>}
 */
async function hasBuildManifest(env, dir, depth = 0) {
  if (depth > 2) {
    return false;
  }
  if (await env.exists(env.path.join(dir, 'product-info.json'))) {
    return true;
  }
  for (const entry of await env.list(dir)) {
    if (
      entry.type === 'dir' &&
      (await hasBuildManifest(env, entry.path, depth + 1))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extension roots left behind when no local editor uses them. Only stable VS
 * Code writes `~/.vscode/extensions`; other forks and the remote server have
 * their own roots and rule.
 */
async function leftBehindVscodeRoots(env, home, roots) {
  if (!home || (await vscodeUsesExtensions(env, home))) {
    return [];
  }
  const existing = [];
  for (const root of roots) {
    if ((await env.stat(root))?.type === 'dir') {
      existing.push(root);
    }
  }
  return existing;
}

/** Rules with their scope bases, glob patterns and discovered paths. */
async function planRules(context, rules, homes, tmpDirs) {
  const { env } = context;
  const planned = [];
  for (const rule of rules) {
    // System caches are root-only. Expanding them as a normal user only
    // records EACCES errors for paths the scan cannot delete anyway.
    if (rule.scope === 'system' && !(await env.isRoot())) {
      continue;
    }
    for (const base of scopeBases(rule, homes, tmpDirs)) {
      if (
        rule.tmpBasename &&
        env.path.basename(base.tmp) !== rule.tmpBasename
      ) {
        continue;
      }
      planned.push({
        rule,
        base,
        patterns: rule.discover ? [] : rulePatterns(env, rule, base),
        discovered: rule.discover
          ? await discoveredPaths(context, rule, base)
          : [],
      });
    }
  }
  return planned;
}

function ageFilter(context, rule) {
  const { options } = context;
  if (rule.minAge === 'stale') {
    return (usage) =>
      olderThan(context, usage.newestMtimeMs, options.staleAgeMs);
  }
  if (rule.minAge === 'inactive') {
    return (usage) =>
      olderThan(context, usage.newestMtimeMs, options.inactiveMs);
  }
  return () => true;
}

function requiresMtime(rule) {
  return rule.mtime ?? (rule.scope === 'tmp' || Boolean(rule.minAge));
}

/** Keep the latest installed revision of each browser and platform family. */
function olderVersions(env, rule, paths, stats) {
  if (!rule.versionPattern) {
    return paths;
  }
  const groups = new Map();
  for (const target of paths) {
    if (stats.get(target)?.type !== 'dir') {
      continue;
    }
    const match = rule.versionPattern.exec(env.path.basename(target));
    if (!match) {
      continue;
    }
    const family = `${env.path.dirname(target)}\0${match.groups.family ?? ''}`;
    groups.set(family, [
      ...(groups.get(family) ?? []),
      { target, version: match.groups.version },
    ]);
  }
  const old = new Set();
  for (const entries of groups.values()) {
    entries.sort((a, b) => compareVersions(b.version, a.version));
    env.scanScope?.recognized?.push({ path: entries[0].target, rule: rule.id });
    for (const entry of entries.slice(1)) {
      old.add(entry.target);
    }
  }
  return paths.filter((target) => old.has(target));
}

/** What cleanup re-verifies right before deleting, by the rule's `git` mode. */
const GIT_RECHECKS = {
  ifPresent: { type: 'scratch' },
  clone: { type: 'clone' },
};

async function activityChecks(env, rule, paths) {
  const profile = profileChecks(env.path, paths[0]);
  const appRoot = rule.markers
    ? env.path.dirname(paths[0].replace(/[/\\]Service Worker[/\\].*$/, ''))
    : null;
  return {
    busy: [
      ...(rule.busy ?? []),
      ...(appRoot ? [env.path.basename(appRoot)] : []),
    ],
    cwd:
      rule.scope === 'tmp' &&
      rule.id !== 'docker-desktop-update-images' &&
      (rule.directoryOnly || (await env.stat(paths[0]))?.type === 'dir')
        ? paths[0]
        : null,
    mtime: requiresMtime(rule),
    // A PATH entry inside the path only counts as use unless the rule
    // opts out (a manager keeps its own bin directory on PATH).
    searchPath: rule.searchPathBusy !== false,
    ...profile,
  };
}

async function buildItem(context, rule, base, group, homes) {
  const { env } = context;
  const paths = group.map((entry) => entry.path);
  rule = storageRule(env, rule, base, paths[0]);
  if (rule.recognizeSafe) {
    rule = { ...rule, description: await macDescription(env, rule, paths[0]) };
  }
  const { action, blocker } = await nativeAction(context, rule, base, paths);
  const scope = rule.scope ?? 'home';
  const item = makeItem(env, {
    rule: rule.id,
    kind: rule.kind ?? (scope === 'tmp' ? 'leftover' : 'cache'),
    ecosystem: rule.ecosystem,
    description: rule.description,
    path: paths[0],
    paths,
    ...itemSize(group.map((entry) => [entry.path, entry.usage])),
    sizeEstimated: group.some((entry) => entry.usage.estimated),
    newestMtimeMs: Math.max(...group.map((e) => e.usage.newestMtimeMs ?? 0)),
    tier: rule.tier ?? 'safe',
    requiresConfirmation: rule.requiresConfirmation ?? null,
    reason:
      rule.reason ??
      (rule.minAge
        ? `untouched for longer than the ${rule.minAge === 'stale' ? 'activity' : 'inactivity'} window`
        : 're-downloaded or re-created on demand'),
    recheck:
      rule.recheck === 'obsolete'
        ? { type: 'obsolete' }
        : rule.recheck === 'vscode-leftover'
          ? { type: 'vscode-leftover' }
          : GIT_RECHECKS[rule.git],
    action: action ?? { type: 'none' },
    checks: await activityChecks(env, rule, paths),
  });
  block(item, blocker);
  for (const entry of group) {
    block(item, unknownAge(entry.usage, context.options));
  }
  if (rule.appClone) {
    await describeAppClone(context, rule, item, homes);
  }
  await addBlockers(context, rule, item);
  return item;
}

async function describeAppClone(context, rule, item, homes) {
  const { env } = context;
  const appDirs = rule.appClone.installed
    .flatMap((dir) =>
      homes.map((home) => expandRulePath(dir, { home, pathApi: env.path }))
    )
    .filter(Boolean);
  const { executables, sharedWith } = await appCloneDetails(env, item.path, [
    ...new Set(appDirs),
  ]);
  item.checks.executables = executables;
  // st_blocks/du include shared APFS extents. Even a different executable
  // inode or a missing installed app cannot establish unique allocation.
  item.sharedWith = sharedWith;
  item.sharingUncertain = true;
  item.apparentBytes = item.allocatedBytes ?? item.bytes;
  item.bytes = 0;
  item.reason =
    'APFS clone may share its disk blocks; exclusive allocation is unverified';
}

async function checkPermissions(env, rule, item) {
  if (rule.scope === 'system' && !(await env.isRoot())) {
    block(item, 'system location, run as root to clean it');
  }
  if (rule.checkParentWritable && !(await env.isRoot())) {
    for (const target of item.paths) {
      const writable =
        typeof env.parentWritable === 'function'
          ? await env.parentWritable(target)
          : true;
      if (!writable) {
        block(
          item,
          `${env.path.dirname(target)} is owned by another user; run as root to remove it`
        );
      }
    }
  }
}

async function addBlockers(context, rule, item) {
  const { env, git } = context;
  await checkPermissions(env, rule, item);
  block(item, await updateBlocker(env, item));
  if (INVENTORY_RULES.some((r) => r.id === rule.id)) {
    await inventoryBlockers(context, item);
  }
  if (rule.git) {
    for (const target of item.paths) {
      for (const reason of rule.git === 'clone'
        ? await git.cloneBlockers(target)
        : await git.treeBlockers(target, {
            allowNoRepo: rule.git === 'ifPresent',
          })) {
        block(item, reason);
      }
    }
  }
  if (rule.registry === 'playwright') {
    context.playwrightRegistries ??= new Map();
    for (const target of item.paths) {
      block(
        item,
        await playwrightBlocker(env, target, context.playwrightRegistries)
      );
    }
  }
  const busy = await scanTimeBusy(context, item);
  if (item.rule === 'formal-ai-cache') {
    const live = context.liveness;
    const evidence = live?.processUsage(item.paths) ?? null;
    item.activity = {
      evidence,
      visibility:
        !live || live.probeError || env.unreadableProcesses?.length
          ? 'limited'
          : 'observed processes and handles only',
    };
    if (evidence) {
      block(item, `busy: ${evidence}`);
    }
    if (item.activity.visibility === 'limited') {
      block(
        item,
        'activity uncertain: incomplete process or handle visibility'
      );
    }
  }
  if (busy) {
    block(item, `busy: ${busy}`);
  }
}

const namesRule = (entry, rule) =>
  entry === rule.id || entry.includes(`:${rule.id}:`);

/**
 * Rules of `rules` that `only` entries name directly or through an item id
 * (`env:rule:path`), when every entry names a global or version rule; null
 * when an entry may match anything else and every rule has to run.
 */
export function targetedRules(only = [], rules = GLOBAL_RULES) {
  const targetable = [...GLOBAL_RULES, ...VERSION_RULES];
  const covered =
    only.length > 0 &&
    only.every((entry) => targetable.some((rule) => namesRule(entry, rule)));
  return covered
    ? rules.filter((rule) => only.some((entry) => namesRule(entry, rule)))
    : null;
}

// Attribute failures in a shared glob expansion to every applicable rule,
// including denied ancestors of an otherwise matching leaf.
async function expandPlanned(context, planned) {
  const { env } = context;
  env.matchingRules = (target) => {
    const depth = target.split(env.path.sep).length;
    return planned
      .filter((entry) =>
        entry.patterns.some((pattern) =>
          matchesGlob(
            target,
            pattern.split(env.path.sep).slice(0, depth).join(env.path.sep)
          )
        )
      )
      .map((entry) => entry.rule.id);
  };
  try {
    const matches = await timed(context.timings, 'global:expand', () =>
      expandGlobPaths(
        env,
        planned.flatMap((entry) => entry.patterns)
      )
    );
    const typedPaths = planned
      .filter(
        ({ rule }) => rule.directoryOnly || rule.fileOnly || rule.versionPattern
      )
      .flatMap(({ patterns, discovered }) => [
        ...patterns.flatMap((pattern) => matches.get(pattern) ?? []),
        ...discovered,
      ]);
    const stats = await timed(context.timings, 'global:stat', () =>
      env.statMany([...new Set(typedPaths)])
    );

    return { matches, stats };
  } finally {
    delete env.matchingRules;
  }
}

function selectedRules(options, rules) {
  if (options.safeOnly) {
    rules = rules.filter(
      (rule) => rule.recognizeSafe || (rule.tier ?? 'safe') === 'safe'
    );
  }
  if (options.enforceAge) {
    rules = rules.map((rule) => ({
      ...rule,
      priority: Number(requiresMtime(rule)),
      mtime: true,
    }));
  }
  return rules;
}

/**
 * Scans global cache and leftover locations.
 * @returns {Promise<object[]>} report items
 */
export async function scanGlobal(
  context,
  { rules = targetedRules(context.options.only) ?? GLOBAL_RULES } = {}
) {
  const { env, options } = context;
  const homes = options.homes ?? (await env.homeDirs());
  const tmpDirs = options.tmpDirs ?? (await env.tmpDirs());
  rules = selectedRules(options, rules);
  const seen = new Set();
  // The catch-all clone rule comes last and must respect earlier claims.
  // Delay even its two-level glob and Git reads until ordinary work finishes.
  const clones = context.deferGlobal
    ? rules.filter((r) => r.git === 'clone')
    : [];
  if (clones.length) {
    rules = rules.filter((r) => r.git !== 'clone');
  }
  const found = await discover(context, rules, homes, tmpDirs, seen);
  const small = found.filter((entry) => entry.paths.length <= BATCH);
  const large = found.filter((entry) => entry.paths.length > BATCH);
  const measure = (entries) => buildFoundItems(context, entries, homes);
  if (large.length && context.deferGlobal) {
    context.deferGlobal(() => measure(large));
  }
  if (clones.length) {
    context.deferGlobal(async () => {
      env.ruleProgress = { rule: clones[0].id, phase: 'expand' };
      context.progress?.();
      return measure(await discover(context, clones, homes, tmpDirs, seen));
    });
  }
  return measure(context.deferGlobal ? small : [...small, ...large]);
}

async function discover(context, rules, homes, tmpDirs, seen) {
  const { env } = context;
  const planned = await planRules(context, rules, homes, tmpDirs);
  const { matches, stats } = await expandPlanned(context, planned);
  const found = [];
  for (const { rule, base, patterns, discovered } of planned) {
    const candidates = [
      ...new Set([
        ...patterns.flatMap((pattern) => matches.get(pattern) ?? []),
        ...discovered,
      ]),
    ].filter((target) => !seen.has(target));

    let remaining = candidates.length;
    env.ruleProgress = { rule: rule.id, phase: 'accept', remaining };
    const accepted = [];
    for (const target of candidates) {
      // Acceptance can read Git metadata of thousands of temporary entries
      // without passing through the environment, so honour the budget here.
      env.ruleProgress.remaining = remaining--;
      if (candidates.length > BATCH && remaining % BATCH === 0) {
        context.progress?.();
      }
      checkSignal(env.signal);
      if (
        !(await timed(context.timings, 'global:accept', () =>
          acceptedPath(env, rule, target, stats, seen, base.tmp)
        ))
      ) {
        continue;
      }
      if (
        rule.recognizeSafe &&
        !(await withinLibrary(env, base.home, target))
      ) {
        continue;
      }
      accepted.push(target);
      seen.add(target);
    }
    const paths = olderVersions(env, rule, accepted, stats);
    if (!paths.length) {
      continue;
    }
    // Only the new profile leaves need recursive timestamps.
    const profiles = paths.filter((target) => profileChecks(env.path, target));
    if (!profiles.length) {
      found.push({ rule, base, paths });
    } else {
      found.push({ rule: { ...rule, mtime: true }, base, paths: profiles });
      const other = paths.filter((target) => !profileChecks(env.path, target));
      if (other.length) {
        found.push({ rule, base, paths: other });
      }
    }
  }
  return found;
}

const BATCH = 32;

async function measureBatch(context, entry) {
  const { env, options } = context;
  const { rule, paths } = entry;
  const batch = paths.slice(entry.offset, entry.offset + BATCH);
  env.ruleProgress = {
    rule: rule.id,
    phase: 'measure',
    remaining: paths.length - entry.offset,
  };
  if (paths.length > BATCH) {
    context.progress?.();
  }
  checkSignal(env.signal);
  await timed(context.timings, 'global:resolve', () =>
    resolvePaths(context, batch)
  );
  const usages = await timed(context.timings, 'global:measure', () =>
    env.usageMany(batch, {
      mtime: requiresMtime(rule),
      cache: !options.enforceAge,
    })
  );
  for (const path of batch) {
    if (storageRule(env, rule, entry.base, path).reportOnly) {
      env.scanScope?.recognized?.push({ path, rule: rule.id });
    }
  }
  const accept = ageFilter(context, rule);
  const measured = batch
    .map((target) => ({ path: target, usage: usages.get(target) }))
    .filter(({ usage }) => usage && accept(usage));
  if (!rule.aggregate && !env.writableLayer && env.scanScope) {
    for (const { usage } of measured) {
      if (usage.bytes < options.minSizeBytes) {
        const below = (env.scanScope.belowThreshold ??= {});
        const small = (below[rule.id] ??= { count: 0, bytes: 0 });
        small.count++;
        small.bytes += usage.bytes;
      }
    }
  }
  entry.offset += batch.length;
  if (rule.aggregate) {
    // Never issue a native action for a partially measured aggregate.
    entry.measured.push(...measured);
    return entry.offset === paths.length && entry.measured.length
      ? [entry.measured]
      : [];
  }
  return measured
    .filter(
      ({ usage }) =>
        env.writableLayer || usage.bytes >= (options.minSizeBytes ?? 0)
    )
    .map((value) => [value]);
}

async function buildFoundItems(context, found, homes) {
  const items = scanItems(context);
  const queue = found
    .map((entry) => ({ ...entry, offset: 0, measured: [] }))
    .sort(
      (a, b) =>
        (a.rule.priority ?? Number(requiresMtime(a.rule))) -
        (b.rule.priority ?? Number(requiresMtime(b.rule)))
    );
  while (queue.length) {
    const entry = queue.shift();
    const groups = await measureBatch(context, entry);
    for (const group of groups) {
      const item = await timed(context.timings, 'global:item', () =>
        buildItem(context, entry.rule, entry.base, group, homes)
      );
      items.push(item);
      if ((await context.ready?.([item])) === false) {
        return items;
      }
    }
    if (entry.offset < entry.paths.length) {
      queue.push(entry);
    }
  }
  context.env.ruleProgress = null;
  return items;
}

/**
 * Whether `target` or one of its ancestors is in `claimed`. Both come from
 * the same glob expansion, so ancestors compare as plain strings and the
 * cost is the path depth, not the number of claimed paths.
 */
function claimedAbove(env, target, claimed) {
  for (let dir = target; ; dir = env.path.dirname(dir)) {
    if (claimed.has(dir)) {
      return true;
    }
    if (env.path.dirname(dir) === dir) {
      return false;
    }
  }
}

/**
 * A temporary directory holding a Git work tree with a network remote,
 * outside every path another rule (or a parent clone) already claimed.
 */
async function tempClone(env, target, seen) {
  if (env.kind !== 'host' || claimedAbove(env, target, seen)) {
    return false;
  }
  try {
    // Other users' temporary directories are unreadable; that is no error.
    const { commonDir } = await gitDirectories(target);
    return (await networkRemotes(commonDir)).length > 0;
  } catch {
    return false;
  }
}

async function acceptedPath(env, rule, target, stats, seen, tmp) {
  const name = env.path.basename(target);
  if (rule.excludeNames?.includes(name)) {
    return false;
  }
  if (rule.directoryOnly && stats.get(target)?.type !== 'dir') {
    return false;
  }
  if (rule.git === 'clone' && !(await tempClone(env, target, seen))) {
    return false;
  }
  if (rule.fileOnly && stats.get(target)?.type !== 'file') {
    return false;
  }
  if (
    rule.protectProfiles &&
    /(?:mcp|profile|userdata|user-data)/i.test(name)
  ) {
    return false;
  }
  return (
    (await inventoryMatch(env, rule, target, tmp)) &&
    acceptedProfile(env, rule, target)
  );
}

async function acceptedProfile(env, rule, target) {
  if (
    rule.id === 'package-registry-manager-browser-caches' ||
    (rule.id === 'electron-profile-caches' && restrictedProfile(target)) ||
    profileChecks(env.path, target)
  ) {
    return verifiedProfile(env, target);
  }
  if (!rule.markers) {
    return true;
  }
  const parent = env.path.dirname(
    target.replace(/[/\\]Service Worker[/\\].*$/, '')
  );
  return (
    await Promise.all(
      rule.markers.map((marker) => env.exists(env.path.join(parent, marker)))
    )
  ).some(Boolean);
}
