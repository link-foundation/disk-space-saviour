import { performance } from 'node:perf_hooks';
import { setInterval, clearInterval } from 'node:timers';
import { bytecodeCache, bytecodePaths } from './scanners/bytecode.js';
import { updateBlocker } from './scanners/update-safety.js';
import { scanCoverageSummary } from './coverage.js';
import { decisions } from './decisions.js';
import { protectedStorage } from './rules/agent-storage.js';
import { ageRestriction, inheritWindow, unknownAge } from './activity.js';
/**
 * `clean(report, options) → AuditLog`: acts on the items of a report.
 *
 * Before touching an item the cleaner re-checks it against the live
 * system: it re-measures the paths, refreshes the process and open-file
 * probe, re-runs the Git checks and, for superseded Rust artifacts,
 * re-derives which hashes are superseded. Stopped containers are
 * re-inspected (still stopped, not restarted since the scan, Git state
 * still clean) and their logs and inspect data are saved before a plain
 * `docker rm`. Long-running processes of each environment are watched
 * across the cleanup (see ./health.js). Every decision lands in the audit
 * log.
 */

import { changedProjectMarkers } from './scanners/project-markers.js';
import { selectionBytes } from './env/hardlinks.js';
import { once } from 'node:events';
import { createWriteStream, promises as fsp } from 'node:fs';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { backupDirectory, recordAudit, startAudit } from './audit.js';
import { PhaseTimer } from './timings.js';
import { DiskObservations } from './disk-observations.js';
import { configureContainerHost } from './docker/writable.js';
import { DockerCli, assertAllowed, parseDockerSize } from './docker/cli.js';
import {
  containerGitState,
  containerNamed,
  gitBlockersForRemoval,
  investigationBlocker,
  investigationExpired,
  runningBindMounts,
} from './docker/containers.js';
import { imageNamed } from './docker/images.js';
import { resolveEnvironment } from './env/resolve.js';
import { configureScanPolicy } from './env/policy.js';
import { configureCacheRoots } from './env/cache-roots.js';
import { environmentScope, signalExecutor } from './env/scope.js';
import { batches } from './env/batches.js';
import { GitInspector } from './git.js';
import { HealthWatch } from './health.js';
import { MANAGER_RULES } from './rules/managers.js';
import { cleanShellHooks, shellHookLines } from './shell-hooks.js';
import { consentFlag, dropNested, selectByTier, tierRank } from './items.js';
import { LivenessProbe } from './liveness.js';
import { isMarkedObsolete } from './obsolete-extensions.js';
import { vscodeUsesExtensions } from './vscode.js';
import { playwrightBlocker } from './playwright-registry.js';
import { resolveOptions } from './options.js';
import { isWithin } from './paths.js';
import { OTHER_RULES } from './rules/other.js';
import { compareVersions, VERSION_RULES } from './rules/versions.js';
import { scanVersions } from './scanners/versions.js';
import { foreignDataBlocker } from './scanners/node-modules.js';
import { analyzeRustProfile } from './scanners/rust.js';
import {
  filterItems,
  revalidateReport,
  selfContainerIds,
  scannedEnvironment,
} from './scan.js';

const STOPPED = new Set(['exited', 'created', 'dead']);
const COMMAND_TIMEOUT_MS = 30 * 60 * 1000;
const KIND_ORDER = ['cache', 'leftover', 'build', 'agent-state', 'package'];

/**
 * Cleaning order: tier first, then caches and leftovers before project
 * dependencies, Docker objects, and stopped containers last; larger first.
 */
export function cleanOrder(a, b) {
  const rank = (item) => {
    if (item.kind === 'container') {
      return 4;
    }
    if (item.kind === 'docker') {
      return 3;
    }
    return KIND_ORDER.includes(item.kind) ? 1 : 2;
  };
  return (
    tierRank(a.tier) - tierRank(b.tier) ||
    rank(a) - rank(b) ||
    b.bytes - a.bytes
  );
}

/** Paths whose editor still lists them in the `.obsolete` marker beside them. */
async function stillObsolete(env, paths) {
  const marked = [];
  for (const target of paths) {
    if (await isMarkedObsolete(env, target)) {
      marked.push(target);
    }
  }
  return marked;
}

/** Re-derives which saved paths still qualify for their rule's recheck. */
async function recheckPaths(env, item, paths, options) {
  if (bytecodeCache(env, item)) {
    return bytecodePaths(env, item.path, paths);
  }
  if (item.recheck?.type === 'rust') {
    const current = await analyzeRustProfile(env, item.recheck.profile, {
      staleAgeMs: options.staleAgeMs,
      now: options.now(),
    });
    const part = current[item.recheck.part] ?? current;
    const still = new Set(part.entries.map((entry) => entry.path));
    return { paths: paths.filter((target) => still.has(target)) };
  }
  if (item.recheck?.type === 'obsolete') {
    const marked = await stillObsolete(env, paths);
    return marked.length === 0
      ? { paths: marked, reason: 'the editor no longer marks it obsolete' }
      : { paths: marked };
  }
  if (item.recheck?.type === 'vscode-leftover') {
    const homes = (await env.homeDirs?.()) ?? [env.currentHome];
    const used = await Promise.all(
      homes.filter(Boolean).map((home) => vscodeUsesExtensions(env, home))
    );
    if (used.some(Boolean)) {
      return {
        paths: [],
        reason:
          item.rule === 'vscode-user-data-leftover'
            ? 'a VS Code installation uses this user data again'
            : 'a VS Code installation uses these extensions again',
      };
    }
  }
  return { paths };
}

/** Plain per-path sum: used for before/after measurements of one set. */
function sumBytes(usages, paths = [...usages.keys()]) {
  let total = 0;
  for (const target of paths) {
    total += usages.get(target)?.bytes ?? 0;
  }
  return total;
}

function entryFor(item) {
  return {
    id: item.id,
    env: item.env,
    envLabel: item.envLabel,
    rule: item.rule,
    tier: item.tier,
    kind: item.kind,
    description: item.description,
    path: item.path,
    paths: [...item.paths],
    pathCount: item.paths.length,
    deletedPaths: [],
    skippedPaths: [...(item.kept ?? [])],
    action: item.action?.type ?? 'none',
    plannedBytes: item.bytes,
    status: 'skipped',
    reason: null,
    freedBytes: 0,
    durationMs: 0,
  };
}

async function browserRevisionBlocker(env, item) {
  const rule = OTHER_RULES.find((candidate) => candidate.id === item.rule);
  if (!rule?.versionPattern) {
    return null;
  }
  for (const target of item.paths) {
    const parent = env.path.dirname(target);
    const match = rule.versionPattern.exec(env.path.basename(target));
    if (!match) {
      return `cannot verify browser revision ${target}`;
    }
    const siblings = await env.list(parent);
    const newer = siblings.some((entry) => {
      const other = rule.versionPattern.exec(entry.name);
      return (
        entry.type === 'dir' &&
        other &&
        other.groups.family === match.groups.family &&
        compareVersions(other.groups.version, match.groups.version) > 0
      );
    });
    if (!newer) {
      return `${target} is now the newest installed browser revision`;
    }
    const needed =
      rule.registry === 'playwright' && (await playwrightBlocker(env, target));
    if (needed) {
      return needed;
    }
  }
  return null;
}

async function configureStorage(env, options) {
  await configureScanPolicy(env, options);
  if (env.kind === 'host' && !env.writableLayer) {
    await configureContainerHost(
      env,
      options.docker === false ? [] : await selfContainerIds(env),
      options
    );
  }
}

function imageOnly(bytes, usages) {
  return (
    bytes === 0 && [...usages.values()].some((usage) => usage.imageBytes > 0)
  );
}

export class Cleaner {
  /**
   * @param {object} report output of `scan()`
   * @param {object} options resolved options plus `confirm`, `dryRun`, `env`
   */
  constructor(report, options) {
    this.report = report;
    this.options = inheritWindow(options, report);
    this.contexts = new Map();
    this.health = new HealthWatch(options.priorHealth);
    this.timings = options.timings ?? new PhaseTimer();
    this.descriptors = new Map(
      (report.environments ?? []).map((env) => [env.id, env])
    );
    this.backupRoot = path.join(
      backupDirectory(options),
      new Date(options.now()).toISOString().replace(/[:.]/g, '-')
    );
  }

  context(envId) {
    if (!this.contexts.has(envId)) {
      const descriptor = this.descriptors.get(envId) ?? {
        id: envId,
        chain: [],
      };
      const { env, executor } = resolveEnvironment(descriptor, this.options);
      this.contexts.set(envId, {
        env,
        executor,
        git: new GitInspector(env),
        liveness: new LivenessProbe(env, {
          staleAgeMs: this.options.staleAgeMs,
          inactiveMs: this.options.inactiveMs,
          now: this.options.now,
          ignoreUnreadable: this.options.ignoreUnreadable,
        }),
      });
    }
    return this.contexts.get(envId);
  }

  /**
   * Processes one item and returns its audit entry.
   */
  async process(item) {
    const started = Date.now();
    const entry = entryFor(item);
    try {
      await this.#process(item, entry);
    } catch (error) {
      entry.status = 'failed';
      entry.reason = error.message;
    }
    entry.durationMs = Date.now() - started;
    return entry;
  }

  async #process(item, entry) {
    const stopped = this.health.stopReason(item);
    if (stopped) {
      entry.reason = stopped;
      return;
    }
    if (item.blockers.length > 0) {
      entry.reason = item.blockers.join('; ');
      return;
    }
    if (!(await this.#confirmed(item))) {
      entry.reason = `needs ${consentFlag(item)} or an interactive yes`;
      return;
    }
    const ctx = this.context(item.env);
    const executor = ctx.executor;
    ctx.executor = signalExecutor(executor, this.options.signal);
    try {
      return await environmentScope(ctx.env, this.options.signal, () =>
        this.#processScoped(ctx, item, entry)
      );
    } finally {
      ctx.executor = executor;
    }
  }

  async #processScoped(ctx, item, entry) {
    const fresh = await this.timings.measure('recheck', () =>
      this.#recheck(ctx, item)
    );
    entry.skippedPaths.push(...(fresh.skipped ?? []));
    if (fresh.reason) {
      entry.reason = fresh.reason;
      return;
    }

    entry.plannedBytes = fresh.item.bytes;
    entry.paths = [...fresh.item.paths];
    entry.pathCount = fresh.item.paths.length;
    if (this.options.dryRun) {
      await this.#preview(ctx, fresh, entry);
      return;
    }
    await this.timings.measure('health', () =>
      this.health.baseline(ctx.env, item)
    );
    await this.options.diskObservations?.before(ctx.env, fresh.item);
    await this.timings.measure(`execute:${fresh.item.action?.type}`, () =>
      this.#execute(ctx, fresh.item, entry)
    );
    if (entry.status === 'removed') {
      const edits = await this.#cleanShellHooks(ctx, item);
      if (edits?.length > 0) {
        entry.shellEdits = edits;
      }
    }
    const lost = await this.timings.measure('health', () =>
      this.health.check(ctx.env, item)
    );
    if (lost && !entry.reason) {
      entry.reason = lost;
    }
  }

  async #preview(ctx, { item, usages }, entry) {
    entry.status = 'planned';
    if (item.action?.type === 'remove') {
      entry.path = entry.paths[0] ?? entry.path;
      entry.plannedPaths = entry.paths.map((path) => {
        const usage = usages?.get(path);
        return {
          path,
          allocatedBytes: usage?.errors
            ? null
            : (usage?.allocatedBytes ?? usage?.bytes ?? null),
        };
      });
    } else if (item.action?.type === 'command') {
      entry.command = item.action.argv.join(' ');
    }
    const preview = await this.#shellPreview(ctx, item);
    if (preview?.length > 0) {
      entry.shellPreview = preview;
    }
  }

  async #confirmed(item) {
    const flag = item.requiresConfirmation;
    if (!flag || this.options[flag] === true) {
      return true;
    }
    return this.options.confirm
      ? Boolean(await this.options.confirm(item))
      : false;
  }

  /**
   * The manager whose shell hooks this item's removal would clean, or null
   * when shell cleanup is off, the rule has no hooks, or the environment is
   * not a host with a home directory (container homes live inside the
   * container, not on this filesystem).
   */
  #shellCleanupManager(ctx, item) {
    if (!this.options.cleanShellConfig || ctx.env.kind !== 'host') {
      return null;
    }
    const home = ctx.env.currentHome;
    if (!home) {
      return null;
    }
    const manager = MANAGER_RULES.find(
      (rule) => rule.id === item.rule
    )?.shellCleanup;
    return manager ? { manager, home } : null;
  }

  /** Shell config lines the removal would delete, for the dry-run preview. */
  #shellPreview(ctx, item) {
    const target = this.#shellCleanupManager(ctx, item);
    if (!target) {
      return null;
    }
    return shellHookLines(target.manager, {
      home: target.home,
      pathApi: ctx.env.path,
      readText: (file) => ctx.env.readText(file),
    });
  }

  /**
   * Deletes the manager's shell config lines after its directories are
   * gone. Every file is backed up under the run's backup directory before
   * it is rewritten.
   */
  #cleanShellHooks(ctx, item) {
    const target = this.#shellCleanupManager(ctx, item);
    if (!target) {
      return null;
    }
    const safe = (value) => value.replace(/[^\w.-]+/g, '_');
    const dir = path.join(this.backupRoot, safe(ctx.env.id), 'shell-config');
    return cleanShellHooks(target.manager, {
      home: target.home,
      pathApi: ctx.env.path,
      readText: (file) => ctx.env.readText(file),
      writeText: (file, text) => fsp.writeFile(file, text),
      backupFor: async (file) => {
        await fsp.mkdir(dir, { recursive: true });
        const backup = path.join(
          dir,
          `${safe(path.basename(file))}.dss-backup`
        );
        await fsp.copyFile(file, backup);
        return backup;
      },
    });
  }

  async #recheck(ctx, item) {
    const type = item.action?.type;
    if (item.sizeUnknown && item.paths.length) {
      return { reason: 'writable-layer size unknown' };
    }
    const restriction =
      protectedStorage(item) ?? ageRestriction(item, this.options);
    if (restriction) {
      return { reason: restriction };
    }
    if (type === 'docker-rm') {
      const git = await containerGitState(
        new DockerCli(ctx.executor),
        item.action.containerId,
        { fresh: true }
      );
      const blockers = gitBlockersForRemoval(
        git,
        item.action.containerId,
        this.options
      );
      return blockers.length > 0 ? { reason: blockers.join('; ') } : { item };
    }
    if (type === 'none' || item.paths.length === 0) {
      return { item };
    }
    const changed = await ctx.env.verifyChain?.();
    if (changed) {
      return { reason: changed };
    }
    await configureStorage(ctx.env, this.options);
    for (const target of item.paths) {
      const boundary = ctx.env.scanPolicy.removalReason(target);
      if (boundary) {
        return { reason: boundary };
      }
    }
    return this.#remeasure(ctx, item, type);
  }

  async #remeasure(ctx, item, type) {
    const rechecked = await recheckPaths(
      ctx.env,
      item,
      item.paths,
      this.options
    );
    if (rechecked.reason) {
      return rechecked;
    }
    let paths = rechecked.paths;
    const usages = await ctx.env.usageMany(paths);
    for (const target of paths) {
      const reason = unknownAge(usages.get(target), this.options);
      if (reason) {
        return { reason };
      }
    }
    paths = paths.filter((target) => usages.get(target));
    if (paths.length === 0) {
      return { reason: 'nothing left to remove (already gone or rebuilt)' };
    }
    const newest = Math.max(
      0,
      ...[...usages.values()].map((u) => u?.newestMtimeMs ?? 0)
    );
    const fresh = {
      ...item,
      paths,
      bytes: selectionBytes(usages, paths).bytes,
      checks: this.options.enforceAge
        ? { ...item.checks, mtime: true }
        : item.checks,
      newestMtimeMs: newest || item.newestMtimeMs,
      action: type === 'remove' ? { ...item.action, paths } : item.action,
    };
    if (imageOnly(fresh.bytes, usages)) {
      return {
        reason:
          'all bytes are in the image layer; rebuild the image to reclaim them',
      };
    }
    if ([...usages.values()].some((usage) => usage.sizeUnknown)) {
      return {
        reason:
          [...usages.values()].find((u) => u.layerReason)?.layerReason ??
          ctx.env.writableLayer?.reason ??
          'writable-layer size unknown; inspect container/image storage before cleanup',
      };
    }
    const staticBlocker = await this.#staticBlocker(ctx, fresh);
    if (staticBlocker) {
      return { reason: staticBlocker };
    }
    const safety = await this.#safetyBlocker(ctx, fresh, type);
    if (!safety && item.rule === 'chromium-code-sign-clones') {
      // Re-measuring a saved/streamed item with du must not restore its
      // apparent bytes, including in emergency dry-run projections.
      return { reason: 'APFS clone exclusive allocation is unverified' };
    }
    const result = safety
      ? { reason: safety }
      : this.#withoutOpenPaths(ctx, fresh, usages);
    return {
      ...result,
      usages,
      skipped: [...(rechecked.skipped ?? []), ...(result.skipped ?? [])],
    };
  }

  /**
   * Items checked path by path (`checks.perPath`) lose only the paths a
   * process holds open; the rest stays eligible.
   */
  #withoutOpenPaths(ctx, item, usages) {
    if (!item.checks?.perPath) {
      return { item };
    }
    const open = ctx.liveness.openPathsOf(item.paths);
    const skipped = [...open].map(([target, reason]) => ({
      path: target,
      reason,
    }));
    const paths = item.paths.filter((target) => !open.has(target));
    if (paths.length === 0) {
      return { reason: `busy: every path is in use (${skipped[0].reason})` };
    }
    return {
      item: {
        ...item,
        paths,
        bytes: selectionBytes(usages, paths).bytes,
        action: { ...item.action, paths },
      },
      skipped,
    };
  }

  async #staticBlocker(ctx, item) {
    const update = await updateBlocker(ctx.env, item);
    if (update) {
      return update;
    }
    if (item.recheck?.type === 'version') {
      if (!ctx.cacheRootsConfigured) {
        await configureCacheRoots(ctx.env, await ctx.env.homeDirs());
        ctx.cacheRootsConfigured = true;
      }
      const rule = VERSION_RULES.find(
        (candidate) => candidate.id === item.rule
      );
      const candidates = await scanVersions(
        {
          ...ctx,
          options: {
            ...this.options,
            homes: [item.recheck.home],
            freshSizes: true,
            roots: this.report.options.roots ?? [],
          },
          now: this.options.now(),
          liveness: null,
        },
        { rules: [rule] }
      );
      const current = candidates.find(
        (candidate) => candidate.path === item.path
      );
      if (!current) {
        return `${item.path} is now current, pinned, or the newest installed version`;
      }
      // Locks of running processes and data reinstalling would not restore.
      if (current.blockers.length > 0) {
        return current.blockers[0];
      }
    }
    if (
      item.recheck?.type === 'pyenv-envs' &&
      (await ctx.env.list(ctx.env.path.join(item.path, 'envs'))).length > 0
    ) {
      return 'contains pyenv virtual environments';
    }
    if (await changedProjectMarkers(ctx.env, item)) {
      return 'project markers or contents changed since the scan';
    }
    if (item.lockfiles) {
      const entries = await ctx.env.list(item.project);
      if (!entries.some((entry) => item.lockfiles.includes(entry.name))) {
        return `no lockfile remains in ${item.project}`;
      }
    }
    return browserRevisionBlocker(ctx.env, item);
  }

  async #safetyBlocker(ctx, item, type) {
    await ctx.liveness.refresh(!this.options.dryRun, this.timings);
    await ctx.liveness.resolve([
      ...item.paths,
      ...(item.checks?.profilePaths ?? []),
    ]);
    await ctx.liveness.resolveExecutables(item.checks?.executables);
    const busy = ctx.liveness.busyReason(item);
    if (busy) {
      return `busy: ${busy}`;
    }
    const mount = await this.#bindMountBlocker(ctx, item, type);
    if (mount) {
      return mount;
    }
    if (item.rule === 'node-modules' && type === 'remove') {
      const foreign = await foreignDataBlocker(ctx.env, item.path);
      if (foreign) {
        return foreign;
      }
    }
    return this.#gitBlocker(ctx, item);
  }

  async #bindMountBlocker(ctx, item, type) {
    // Only host findings stream before daemon discovery. A leaf without a
    // Docker client can still be cleaned through its parent daemon.
    const streamingHost = this.options.streaming && ctx.env.kind === 'host';
    if (
      type === 'remove' &&
      (this.report.docker?.daemons?.some(
        (daemon) => daemon.env === ctx.env.id
      ) ||
        streamingHost)
    ) {
      const docker = new DockerCli(ctx.executor);
      if (streamingHost && !(await docker.info())) {
        return this.options.docker === true
          ? 'cannot verify running Docker bind mounts'
          : null;
      }
      const mounts = await runningBindMounts(docker);
      for (const mount of mounts) {
        if (
          item.paths.some(
            (target) =>
              isWithin(target, mount.source, ctx.env.path) ||
              isWithin(mount.source, target, ctx.env.path)
          )
        ) {
          return `bind-mounted by running container ${mount.containerId}`;
        }
      }
    }
    return null;
  }

  async #gitBlocker(ctx, item) {
    if (item.recheck?.type === 'clone') {
      ctx.git.invalidate();
      const blockers = await ctx.git.cloneBlockers(item.path);
      return blockers.length > 0 ? blockers.join('; ') : null;
    }
    if (
      item.project ||
      item.rule === 'gh-issue-solver-workdirs' ||
      item.recheck?.type === 'scratch'
    ) {
      ctx.git.invalidate();
      const blockers =
        item.rule === 'gh-issue-solver-workdirs' ||
        item.recheck?.type === 'scratch'
          ? await ctx.git.treeBlockers(item.path, {
              allowNoRepo: item.recheck?.type === 'scratch',
            })
          : await ctx.git.pathBlockers(item.path, {
              requireClean: false,
            });
      if (blockers.length > 0) {
        return blockers.join('; ');
      }
    }
    return null;
  }

  async #execute(ctx, item, entry) {
    const { action } = item;
    if (action.type === 'remove') {
      await this.#removePaths(ctx, item, entry);
    } else if (action.type === 'command') {
      await this.#command(ctx, item, entry);
    } else if (action.type === 'docker-rm') {
      await this.#removeContainer(ctx, item, entry);
    } else {
      entry.reason = 'no safe action for this item';
    }
  }

  /**
   * Removes the paths one by one, re-checking liveness before each. A busy
   * item stops; an item checked path by path skips just the busy path.
   */
  async #removePaths(ctx, item, entry) {
    if (ctx.env.kind === 'container' && item.checks?.perPath) {
      return this.#removeBatches(ctx, item, entry);
    }
    for (const target of item.action.paths) {
      if (this.options.signal?.aborted) {
        throw new Error('cleanup aborted');
      }
      const blocker = await this.#removalBlocker(ctx, item, target);
      if (blocker) {
        entry.reason = blocker;
        return;
      }
      const usage = await ctx.env.usage(target);
      const inUse = this.#pathActivity(ctx, item, target, usage);
      if (inUse) {
        entry.skippedPaths.push({ path: target, reason: inUse });
        continue;
      }
      // The usage walk may discover an excluded child that was added since scan.
      const boundary = ctx.env.scanPolicy.removalReason(target);
      if (boundary) {
        entry.reason = boundary;
        return;
      }
      if (bytecodeCache(ctx.env, item)) {
        const check = await bytecodePaths(ctx.env, item.path, [target]);
        if (check.reason) {
          entry.skippedPaths.push({
            path: target,
            reason: check.skipped[0]?.reason ?? check.reason,
          });
          continue;
        }
      }
      await this.#deletePaths(
        ctx,
        entry,
        [target],
        selectionBytes(new Map([[target, usage]]), [target])
      );
    }
    if (entry.deletedPaths.length === 0 && entry.skippedPaths.length > 0) {
      entry.reason =
        'every path was in use, recently written or no longer verified';
    }
  }

  async #removeBatches(ctx, item, entry) {
    for (const batch of batches(item.action.paths)) {
      if (!(await this.#removeBatch(ctx, item, entry, batch))) {
        return;
      }
    }
  }

  /** One short remote deletion per batch, after fresh health/liveness/boundary checks. */
  async #removeBatch(ctx, item, entry, batch) {
    await configureScanPolicy(ctx.env, this.options);
    await ctx.liveness.refresh(true);
    const stopped = this.health.verify(item, ctx.liveness.processList());
    if (stopped) {
      entry.reason = stopped;
      return false;
    }
    await ctx.liveness.resolve(batch);
    const usages = await ctx.env.usageMany(batch);
    const { selected, reason } = this.#batchSelection(
      ctx,
      item,
      entry,
      batch,
      usages
    );
    if (reason) {
      entry.reason = reason;
      return false;
    }
    if (!selected.length) {
      return true;
    }
    await this.#deletePaths(
      ctx,
      entry,
      selected,
      selectionBytes(usages, selected)
    );
    const lost = await this.health.check(ctx.env, item);
    if (lost) {
      entry.reason = lost;
    }
    return !lost;
  }

  #batchSelection(ctx, item, entry, batch, usages) {
    const selected = [];
    for (const target of batch) {
      const blocker =
        ctx.env.scanPolicy.removalReason(target) ??
        ctx.liveness.busyReason({ ...item, paths: [target] });
      if (blocker) {
        return { selected: [], reason: blocker };
      }
      const usage = usages.get(target);
      const busy = this.#pathActivity(ctx, item, target, usage);
      const unavailable = this.#unavailableUsage(usage);
      if (busy || unavailable) {
        entry.skippedPaths.push({ path: target, reason: busy ?? unavailable });
      } else {
        selected.push(target);
      }
    }
    return { selected };
  }

  #unavailableUsage(usage) {
    if (!usage) {
      return 'path disappeared';
    }
    if (usage.sizeUnknown) {
      return 'writable-layer size unknown';
    }
    return usage.bytes === 0 ? 'no writable bytes remain' : null;
  }

  /** `accounted`: hard-link aware {bytes, sharedBytes} of `selected`. */
  async #deletePaths(ctx, entry, selected, accounted) {
    const estimate = accounted.bytes;
    if (accounted.sharedBytes > 0) {
      entry.sharedBytes = (entry.sharedBytes ?? 0) + accounted.sharedBytes;
    }
    const before = await ctx.env.writableLayer?.allocatedBytes?.(
      selected,
      ctx.env.path
    );
    const changed = await ctx.env.verifyChain?.();
    if (changed) {
      throw new Error(changed);
    }
    if (ctx.env.writableLayer?.desktop && !before) {
      throw new Error('Docker Desktop VM writable blocks unavailable');
    }
    await ctx.env.remove(selected);
    const after = await ctx.env.writableLayer?.allocatedBytes?.(
      selected,
      ctx.env.path
    );
    for (const target of selected) {
      ctx.env.writableLayer?.forget?.(target, ctx.env.path);
    }
    entry.status = 'removed';
    entry.deletedPaths.push(...selected);
    if (ctx.env.writableLayer?.desktop && !after) {
      entry.reason =
        'Docker Desktop VM post-removal measurement unavailable, no bytes credited';
    } else {
      entry.freedBytes += this.#freedBytes(ctx, entry, before, after, estimate);
    }
    await this.options.onProgress?.(entry);
  }

  #freedBytes(ctx, entry, before, after, fallback) {
    if (isMeasured(before) && isMeasured(after)) {
      if (typeof before === 'number' || typeof after === 'number') {
        // A bare path-size delta is not proof of physical recovery (issue 51).
        entry.freedAccounting ??= 'path-delta';
        entry.freedEstimated = true;
        return Math.max(0, measuredBytes(before) - measuredBytes(after));
      }
      // Link-aware before/after: blocks retained by links outside the
      // deletion set are shared, never credited as physically freed.
      entry.freedAccounting ??= 'hardlink-aware-measurement';
      return Math.max(0, before.bytes - after.bytes);
    }
    // Without a block measurement the hard-link aware selection estimate
    // is reported, and marked as an estimate.
    entry.freedEstimated = true;
    entry.freedAccounting = 'hardlink-aware-estimate';
    return fallback;
  }

  #pathActivity(ctx, item, target, usage) {
    if (usage?.sizeUnknown) {
      return 'writable-layer size unknown';
    }
    if (this.options.enforceAge) {
      const reason =
        unknownAge(usage, this.options) ??
        ctx.liveness.recentWrite(usage?.newestMtimeMs);
      if (reason) {
        return reason;
      }
    }
    return (
      item.checks?.perPath &&
      (ctx.liveness.openInside([target]) ??
        ctx.liveness.recentWrite(usage?.newestMtimeMs))
    );
  }

  async #removalBlocker(ctx, item, target) {
    await configureScanPolicy(ctx.env, this.options);
    const boundary = ctx.env.scanPolicy.removalReason(target);
    if (boundary) {
      return boundary;
    }
    const update = await updateBlocker(ctx.env, item);
    if (update) {
      return update;
    }
    await ctx.liveness.refresh(true);
    const stopped = this.health.verify(item, ctx.liveness.processList());
    if (stopped) {
      return `stopped before ${target}: ${stopped}`;
    }
    await ctx.liveness.resolve([target]);
    await ctx.liveness.resolveExecutables(item.checks?.executables);
    const busy = ctx.liveness.busyReason({ ...item, paths: [target] });
    return busy ? `stopped before ${target}: busy: ${busy}` : null;
  }

  async #command(ctx, item, entry) {
    const { action } = item;
    const isDocker = action.argv[0] === 'docker';
    if (isDocker) {
      assertAllowed(action.argv.slice(1));
    }
    await ctx.liveness.refresh(true);
    const busy = ctx.liveness.busyReason(item);
    if (busy) {
      entry.reason = `busy: ${busy}`;
      return;
    }
    const measure = action.measure ?? [];
    const before = measure.length > 0 ? await ctx.env.usageMany(measure) : null;
    const result = await ctx.env.run(action.argv, {
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
    entry.command = action.argv.join(' ');
    if (result.code !== 0) {
      entry.status = 'failed';
      entry.reason = `\`${entry.command}\` exited with ${result.code}: ${result.stderr.trim().slice(0, 500)}`;
      return;
    }
    entry.status = 'removed';
    const reclaimed = /Total reclaimed space:\s*(\S+)/.exec(result.stdout);
    if (reclaimed) {
      entry.freedBytes = parseDockerSize(reclaimed[1]);
    } else if (before) {
      const after = await ctx.env.usageMany(measure);
      entry.freedBytes = Math.max(0, sumBytes(before) - sumBytes(after));
      entry.freedEstimated = true;
      entry.freedAccounting = 'path-delta';
    } else {
      entry.freedBytes = item.bytes;
      entry.freedEstimated = true;
      entry.freedAccounting = 'hardlink-aware-estimate';
    }
  }

  async #removeContainer(ctx, item, entry) {
    const { containerId, name } = item.action;
    const docker = new DockerCli(ctx.executor);
    const [inspected] = await docker.inspect([containerId]).catch(() => []);
    if (!inspected) {
      entry.reason = 'container no longer exists';
      return;
    }
    const state = inspected.State?.Status;
    if (!STOPPED.has(state)) {
      entry.reason = `container is ${state} now, left alone`;
      return;
    }
    if (
      item.action.finishedAt &&
      inspected.State.FinishedAt !== item.action.finishedAt
    ) {
      entry.reason = 'container ran again since the scan, scan again first';
      return;
    }
    const kept = investigationBlocker(
      inspected.State,
      containerId,
      name,
      this.options
    );
    if (kept) {
      entry.reason = kept;
      return;
    }
    const git = await containerGitState(docker, containerId, { fresh: true });
    const blockers = gitBlockersForRemoval(git, containerId, this.options);
    if (blockers.length > 0) {
      entry.reason = blockers.join('; ');
      return;
    }
    entry.backup = await this.#backupContainer(docker, ctx, item, inspected);
    const [beforeRm] = await docker.inspect([containerId]).catch(() => []);
    if (!beforeRm || !STOPPED.has(beforeRm.State?.Status)) {
      entry.reason = 'container state changed while saving logs, left alone';
      return;
    }
    if (beforeRm.State?.FinishedAt !== inspected.State?.FinishedAt) {
      entry.reason = 'container ran again while saving logs, left alone';
      return;
    }
    const removed = await docker.run(['rm', containerId]);
    if (removed.code !== 0) {
      entry.status = 'failed';
      entry.reason = `docker rm ${name} failed: ${removed.stderr.trim()}`;
      return;
    }
    entry.status = 'removed';
    entry.freedBytes = item.bytes;
    entry.freedEstimated = true;
    entry.freedAccounting = 'hardlink-aware-estimate';
  }

  async #backupContainer(docker, ctx, item, inspected) {
    const safe = (value) => value.replace(/[^\w.-]+/g, '_');
    const dir = path.join(
      this.backupRoot,
      safe(ctx.env.id),
      `${safe(item.action.name)}-${item.action.containerId.slice(0, 12)}`
    );
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'inspect.json'),
      `${JSON.stringify(inspected, null, 2)}\n`
    );
    const child = ctx.executor.spawn(
      docker.argv(['logs', '--timestamps', item.action.containerId])
    );
    const stdout = createWriteStream(path.join(dir, 'stdout.log'));
    const stderr = createWriteStream(path.join(dir, 'stderr.log'));
    child.stdout.pipe(stdout);
    child.stderr.pipe(stderr);
    const [[code]] = await Promise.all([
      once(child, 'close'),
      finished(stdout),
      finished(stderr),
    ]);
    if (code !== 0) {
      throw new Error(`saving docker logs failed (exit ${code}), not removed`);
    }
    return dir;
  }
}

/**
 * Freed and remaining reclaimable bytes per environment.
 */
export function environmentTotals(report, entries) {
  const removed = new Set(
    entries.filter((e) => e.status === 'removed').map((e) => e.id)
  );
  const labels = new Map(
    (report.environments ?? []).map((env) => [env.id, env.label])
  );
  const totals = {};
  const bucket = (env, label) => {
    totals[env] ??= {
      label: labels.get(env) ?? label ?? env,
      freedBytes: 0,
      plannedBytes: 0,
      leftBytes: 0,
      removed: 0,
      planned: 0,
      skipped: 0,
      failed: 0,
    };
    return totals[env];
  };
  for (const entry of entries) {
    const env = bucket(entry.env, entry.envLabel);
    env.freedBytes += entry.freedBytes;
    if (entry.status === 'planned') {
      env.plannedBytes += entry.plannedBytes;
    }
    if (entry.freedEstimated) {
      env.freedEstimated = true;
    }
    env[entry.status]++;
  }
  const left = dropNested(report.items.filter((item) => !removed.has(item.id)));
  for (const item of left) {
    bucket(item.env, item.envLabel).leftBytes += item.bytes;
  }
  return totals;
}

/**
 * Report items that pass `only` and `exclude`, which also apply to a report
 * scanned earlier with other options.
 */
export function wantedItems(report, options) {
  const approved = options.approvedIds ? new Set(options.approvedIds) : null;
  return filterItems(report.items, { ...options, minSizeBytes: 0 }, [], path)
    .filter((item) => options.docker !== false || !dockerItem(item, report))
    .filter((item) => !approved || approved.has(item.id))
    .map((item) => {
      // Older reports predate the remote-copy safeguard.
      if (item.rule === 'gh-run-log-cache') {
        return { ...item, requiresConfirmation: 'removeRunLogs' };
      }
      if (item.action?.type === 'docker-rm') {
        return containerConsent(item, options);
      }
      return item.image && imageNamed(options.removeImages, item.image)
        ? { ...item, requiresConfirmation: null }
        : item;
    });
}

function dockerItem(item, report) {
  return (
    ['docker', 'container'].includes(item.kind) ||
    item.action?.argv?.[0] === 'docker' ||
    (report.environments ?? []).some(
      (env) =>
        env.id === item.env &&
        env.kind === 'container' &&
        (env.depth > 0 || env.chain?.length > 0)
    )
  );
}

/**
 * Applies per-container consent: `--remove-container` approves the removal
 * of that container and lifts its investigation hold, an exact
 * `--allow-dirty-container` id waives its verified Git work.
 */
function containerConsent(item, options) {
  const { containerId, name } = item.action;
  const named = containerNamed(options.removeContainers, containerId, name);
  const dirtyAllowed = options.allowDirtyContainers?.includes(containerId);
  const expired = investigationExpired(
    { FinishedAt: item.container?.owner?.finishedAt },
    options
  );
  if (!named && !dirtyAllowed && !expired) {
    return item;
  }
  const lifted = (reason) =>
    ((named || expired) && reason === item.container?.investigation) ||
    (dirtyAllowed &&
      item.container?.gitBlockers?.includes(reason) &&
      /^Git repository .+ has /.test(reason));
  return {
    ...item,
    requiresConfirmation: named ? null : item.requiresConfirmation,
    blockers: item.blockers.filter((reason) => !lifted(reason)),
  };
}

/**
 * Items `clean()` acts on for the chosen tier, in cleaning order.
 */
export function planItems(report, options) {
  return selectByTier(wantedItems(report, options), options.tier).sort(
    cleanOrder
  );
}

/** Options that only the cleaning run itself may grant. */
export const CONFIRMATION_FLAGS = [
  'removeStoppedContainers',
  'investigationMaxAge',
  'removeContainers',
  'removeImages',
  'removeVscodeExtensions',
  'removeVscodeUserData',
  'removeJetbrainsToolboxApps',
  'removeSteamData',
  'removePythonPackages',
  'removeRunLogs',
  'removePixi',
  'removeHomebrew',
  'cleanShellConfig',
  'includeVolumes',
  'allowDirtyRepos',
  'allowDirtyContainers',
];

/**
 * Scan options of the report overlaid with the clean options. Consent
 * (confirmation flags) is never inherited from the report.
 */
export function cleanOptions(report, input) {
  const options = resolveOptions(input);
  if (options.tier === 'aggressive') {
    throw new Error(
      'aggressive cleanup is available only in emergency mode. Use --tier moderate for ordinary clean or inspect exact paths with --force --dry-run'
    );
  }
  return options;
}

/**
 * Cleans the items of `report` up to `options.tier`.
 * @param {object} report output of `scan()`
 * @param {object} [input] options (see ./options.js) plus `dryRun`,
 *   `confirm(item) → Promise<boolean>`, `env`, `audit: false`
 * @returns {Promise<object>} audit log
 */
export async function clean(report, input = {}) {
  const timings = new PhaseTimer();
  const source = report.report ?? report;
  report = await timings.measure('revalidate', () =>
    revalidateReport(report, input)
  );
  const options = { ...cleanOptions(report, input), timings };
  const diskObservations = new DiskObservations(input.priorFilesystems);
  const audit = startAudit(input.command ?? 'clean', {
    dryRun: Boolean(options.dryRun),
    tier: options.tier,
    sourceCoverage: source.coverage,
    notes: source.notes,
    activityWindowMs: inheritWindow(options, report).staleAgeMs,
    report,
    entries: [...(input.priorEntries ?? [])],
    filesystems: diskObservations.records,
  });
  const persistProgress = async (entry) => {
    if (!audit.entries.includes(entry)) {
      audit.entries.push(entry);
    }
    if (options.audit !== false) {
      await timings.measure('audit-write', () =>
        recordAudit(audit, { ...options, inProgress: true })
      );
    }
  };
  const cleaner = new Cleaner(report, {
    ...options,
    env: options.env ?? scannedEnvironment(report),
    onProgress: persistProgress,
    diskObservations,
  });
  audit.health = cleaner.health.records;
  audit.timings = timings;
  if (options.audit !== false) {
    await recordAudit(audit, { ...options, inProgress: true });
  }
  let heartbeat;
  try {
    await observeHostBefore(diskObservations, cleaner, audit, report);
    const done = new Set(audit.entries.map((entry) => entry.id));
    const pending = planItems(report, options).filter(
      (item) => !done.has(item.id)
    );
    let checked = 0;
    if (options.dryRun && options.onRecheckProgress) {
      const start = performance.now();
      heartbeat = setInterval(
        () =>
          options.onRecheckProgress({
            checked,
            total: pending.length,
            elapsedMs: performance.now() - start,
          }),
        options.recheckProgressMs ?? 5000
      );
    }
    for (const item of pending) {
      if (options.signal?.aborted) {
        throw new Error('cleanup aborted');
      }
      const entry = await cleaner.process(item);
      checked++;
      if (!audit.entries.includes(entry)) {
        audit.entries.push(entry);
      }
      options.onEntry?.(entry, item);
      if (options.audit !== false) {
        await timings.measure('audit-write', () =>
          recordAudit(audit, { ...options, inProgress: true })
        );
      }
    }
  } catch (error) {
    audit.aborted = true;
    audit.error = error.message;
  } finally {
    clearInterval(heartbeat);
  }
  if (!audit.dryRun) {
    await finishDiskObservations(diskObservations, cleaner, audit, report);
  }
  return finishAudit(audit, report, options);
}

async function observeHostBefore(observations, cleaner, audit, report) {
  if (!audit.dryRun && report.host?.env) {
    await observations.before(cleaner.context(report.host.env).env);
  }
}

async function finishDiskObservations(observations, cleaner, audit, report) {
  await observations.finish(audit.entries, (id) => cleaner.context(id).env);
  const host = audit.filesystems.filter(
    (record) => record.env === report.host?.env
  );
  if (host.length === 1) {
    audit.diskBefore = host[0].diskBefore;
    audit.diskAfter = host[0].diskAfter;
    audit.freeBytesDelta = host[0].freeBytesDelta;
  }
}

/**
 * Adds totals and writes the audit log (unless `audit: false`).
 */
export async function finishAudit(audit, report, options) {
  if (options.signal?.aborted) {
    audit.aborted = true;
    audit.error ??= 'cleanup aborted';
  }
  audit.finishedAt = new Date().toISOString();
  audit.freedBytes = audit.entries.reduce((sum, e) => sum + e.freedBytes, 0);
  audit.freedEstimated = audit.entries.some((entry) => entry.freedEstimated);
  audit.plannedBytes = audit.entries
    .filter((e) => e.status === 'planned')
    .reduce((sum, e) => sum + e.plannedBytes, 0);
  audit.environments = environmentTotals(report, audit.entries);
  // What the run had to leave, grouped by the condition that frees it.
  audit.blocked = report.totals?.blocked ?? null;
  audit.coverage = scanCoverageSummary(report);
  audit.notes = [...new Set([...(audit.notes ?? []), ...(report.notes ?? [])])];
  const details = decisions(
    { ...report, notes: audit.notes, auditMode: true },
    wantedItems(report, options),
    audit.entries
  );
  audit.ruleSummary = details.rules;
  audit.skippedSelections = details.skipped;
  // Scanners an incomplete scan never reached contribute no items at all.
  audit.incomplete = (report.environments ?? [])
    .filter(
      (env) =>
        env.scanStatus &&
        env.scanStatus !== 'complete' &&
        env.scanStatus !== 'goal-reached'
    )
    .map((env) => ({ label: env.label, status: env.scanStatus }));
  if (options.audit !== false) {
    await recordAudit(audit, options);
  }
  return audit;
}

function isMeasured(value) {
  return typeof value === 'number' || typeof value?.bytes === 'number';
}

function measuredBytes(value) {
  return typeof value === 'number' ? value : value.bytes;
}
