import { checkSignal } from './scope.js';
import { retryProcessOwners, inspectionHint } from './inspection.js';
/**
 * Base names of a process's executable and `argv[0]`, without duplicates
 * and without the ` (deleted)` suffix of replaced binaries.
 * @param {string} exe target of `/proc/<pid>/exe`
 * @param {string} argv0 first entry of `/proc/<pid>/cmdline`
 * @returns {string[]}
 */
export function processAliases(exe, argv0) {
  const names = [exe.replace(/ \(deleted\)$/, ''), argv0.split(' ')[0]]
    .filter(Boolean)
    .map((value) => path.posix.basename(value));
  return [...new Set(names)];
}

/**
 * State letter and start time (clock ticks since boot) of a process from
 * `/proc/<pid>/stat`. Fields are counted after the parenthesized name,
 * which may hold spaces.
 * @param {string} stat
 * @returns {{state: string|null, startTime: string|null}}
 */
export function parseProcStat(stat) {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return {
    state: fields[0] || null,
    startTime: /^\d+$/.test(fields[19] ?? '') ? fields[19] : null,
  };
}

/**
 * Working directories by pid from `lsof -F pn -d cwd` field output
 * (`p<pid>` starts a process, `n<path>` names its file).
 * @param {string} output
 * @returns {Map<number, string>}
 */
export function parseLsofCwds(output) {
  const cwds = new Map();
  let pid = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
    } else if (line.startsWith('n/') && pid !== null) {
      cwds.set(pid, line.slice(1));
    }
  }
  return cwds;
}

/**
 * Absolute directories of a `PATH` value.
 * @param {string} value
 * @returns {string[]}
 */
export function searchPathDirs(value) {
  return (value ?? '').split(':').filter((dir) => dir.startsWith('/'));
}

/**
 * `PATH` directories by pid from `ps -E -ww -axo pid=,command=` output,
 * which appends the environment of the user's own processes to their
 * arguments. A value ends at the first space, so a directory whose name
 * contains one is not tracked.
 * @param {string} output
 * @returns {Map<number, string[]>}
 */
export function parsePsSearchPaths(output) {
  const paths = new Map();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s/.exec(line);
    if (!match) {
      continue;
    }
    const dirs = [...line.matchAll(/(?:^|\s)PATH=(\S*)/g)].flatMap((found) =>
      searchPathDirs(found[1])
    );
    if (dirs.length > 0) {
      paths.set(Number(match[1]), [...new Set(dirs)]);
    }
  }
  return paths;
}

/**
 * Environment adapter for the machine running dss, backed by node:fs.
 *
 * Scanners only talk to environment adapters, so the same rules run on the
 * host and inside containers (see shell.js).
 */

import { constants as fsConstants, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { procIdentity, procOpenPaths } from './proc.js';
import { CACHE_VARIABLES } from './cache-roots.js';

import { hostExecutor } from '../exec.js';
import { parseBundleIdentifier } from '../app-owners.js';
import { isWithin, matchesGlob } from '../paths.js';
import { realCoreCount } from '../cores.js';
import { mapLimit } from './parallel.js';
import { withLinkAccounting } from './hardlinks.js';
import { directoryFingerprint, SIZE_MAX_AGE } from '../scan-state.js';
import { indexedDirectories } from './platform-index.js';

export const DEFAULT_SKIP_NAMES = [
  '.git',
  '.hg',
  '.svn',
  '.Trash',
  '.cache',
  '.config',
  '.local',
  '.npm',
  '.bun',
  '.yarn',
  '.pnpm-store',
  '.deno',
  '.cargo',
  '.rustup',
  '.m2',
  '.nvm',
  '.pyenv',
  '.rbenv',
  '.sdkman',
  '.elan',
  '.ghcup',
  '.opam',
  '.julia',
  '.gem',
  '.nuget',
  '.pub-cache',
  '.stack',
  '.cabal',
  '.ivy2',
  '.sbt',
  '.hex',
  '.mix',
  '.cpanm',
  '.luarocks',
  '.nimble',
  '.conda',
  '.ccache',
  '.vscode-server',
  '.vscode',
  '.cursor',
  '.cursor-server',
  '.windsurf',
  '.codeium',
  '.qoder',
  '.kiro',
  '.trae',
  '.docker',
  'Library',
  'miniconda3',
  'anaconda3',
  'snap',
  'proc',
  'sys',
  'dev',
];

function entryType(stats) {
  if (stats.isSymbolicLink()) {
    return 'symlink';
  }
  if (stats.isDirectory()) {
    return 'dir';
  }
  if (stats.isFile()) {
    return 'file';
  }
  return 'other';
}

function diskBytes(stats) {
  return typeof stats.blocks === 'number' && stats.blocks >= 0
    ? stats.blocks * 512
    : stats.size;
}

async function safeLstat(target) {
  try {
    return await fsp.lstat(target);
  } catch {
    return null;
  }
}

async function makeWritable(target) {
  const stats = await safeLstat(target);
  if (!stats || stats.isSymbolicLink()) {
    return;
  }
  try {
    await fsp.chmod(target, stats.mode | 0o700);
  } catch {
    return;
  }
  if (stats.isDirectory()) {
    let names;
    try {
      names = await fsp.readdir(target);
    } catch {
      return;
    }
    for (const name of names) {
      await makeWritable(path.join(target, name));
    }
  }
}

function linkOf(stats, file) {
  return {
    path: file,
    id: `${stats.dev}:${stats.ino}`,
    nlink: stats.nlink,
    bytes: diskBytes(stats),
  };
}

export class LocalEnv {
  /**
   * @param {{homes?: string[], tmpDirs?: string[], executor?: object,
   *   platform?: string, vars?: object, skipNames?: string[], id?: string,
   *   label?: string, jobs?: number}} [options]
   */
  constructor(options = {}) {
    this.id = options.id ?? 'host';
    this.kind = 'host';
    this.label = options.label ?? `host (${os.hostname()})`;
    this.path = path;
    this.platform = options.platform ?? process.platform;
    this.executor = options.executor ?? hostExecutor();
    this.options = options;
    // Background worker pool: physical cores by default, `--jobs` overrides.
    this.jobs =
      Number.isInteger(options.jobs) && options.jobs >= 1
        ? options.jobs
        : this.platform === process.platform
          ? realCoreCount()
          : realCoreCount({ platform: this.platform });
    this.protectedPaths = [fileURLToPath(new URL('../../', import.meta.url))];
    this.currentHome = os.homedir();
    this.skipNames = new Set(options.skipNames ?? DEFAULT_SKIP_NAMES);
    this.vars =
      options.vars ??
      Object.fromEntries(
        CACHE_VARIABLES.map((name) => [name, process.env[name]])
      );
  }

  recordAccessError(target, error, privateEntry = false) {
    if (!['EACCES', 'EPERM'].includes(error.code)) {
      return;
    }
    this.accessErrors ??= new Map();
    const advice =
      this.platform === 'darwin' && /Safari|WebKit/.test(target)
        ? 'OS protection may remain even with Full Disk Access.'
        : 'Check read and directory search permissions or scan as the owner.';
    const rules = new Set(this.accessErrors.get(target)?.rules ?? []);
    if (this.ruleProgress?.rule) {
      rules.add(this.ruleProgress.rule);
    } else if (this.matchingRules) {
      for (const id of this.matchingRules(target)) {
        rules.add(id);
      }
    }
    this.accessErrors.set(target, {
      ...(rules.size ? { rules: [...rules] } : {}),
      path: target,
      code: error.code,
      category: 'permission-denied',
      message: `Skipped ${target} (permission denied, ${error.code}). ${advice}`,
      privateEntry,
    });
  }

  /**
   * Access errors as report messages. Paths inside a directory this user
   * cannot enter collapse into one line: nothing inside such a directory
   * can be deleted by this user, so no candidate hides there.
   * @returns {Promise<{errors: object[], notes: string[]}>}
   */
  async accessErrorReport() {
    const errors = [];
    const notes = [];
    const foreign = new Set();
    for (const [target, { privateEntry, ...error }] of this.accessErrors ??
      []) {
      if (privateEntry) {
        foreign.add(target);
        continue;
      }
      const parent = path.dirname(target);
      const io = this.options.fileFs?.access ? this.options.fileFs : fsp;
      const enterable = await io
        .access(parent, fsConstants.X_OK)
        .then(() => true)
        .catch((error) => !['EACCES', 'EPERM'].includes(error.code));
      if (enterable) {
        errors.push(error);
      } else {
        foreign.add(parent);
      }
    }
    if (foreign.size > 0) {
      const [example] = [...foreign].sort();
      notes.push(
        `Skipped ${foreign.size} ${foreign.size === 1 ? 'directory' : 'directories'} because this user lacks access (for example ${example}). Scan as the owner to inspect these directories.`
      );
    }
    this.skippedPrivate = foreign.size;
    return { errors, notes };
  }

  async accessErrorMessages() {
    const { errors, notes } = await this.accessErrorReport();
    return [...errors.map((error) => error.message), ...notes];
  }

  async #lstat(target) {
    try {
      return await (this.options.fileFs ?? fsp).lstat(target);
    } catch (error) {
      this.recordAccessError(target, error);
      return null;
    }
  }

  homeDirs() {
    return Promise.resolve(this.options.homes ?? [os.homedir()]);
  }

  async tmpDirs() {
    if (this.options.tmpDirs) {
      return this.options.tmpDirs;
    }
    const dirs = new Set([os.tmpdir()]);
    if (this.platform !== 'win32' && (await this.exists('/tmp'))) {
      dirs.add('/tmp');
    }
    return [...dirs];
  }

  async exists(target) {
    return (await this.#lstat(target)) !== null;
  }

  async stat(target) {
    const stats = await this.#lstat(target);
    if (!stats) {
      return null;
    }
    return {
      type: entryType(stats),
      size: stats.size,
      bytes: diskBytes(stats),
      mtimeMs: stats.mtimeMs,
      ctimeMs: stats.ctimeMs,
      inode: `${stats.dev}:${stats.ino}`,
      nlink: stats.nlink,
      uid: stats.uid,
      gid: stats.gid,
      mode: stats.mode,
      device: stats.dev,
    };
  }

  async readText(target, maxBytes = 1024 * 1024) {
    checkSignal(this.signal);
    try {
      // procfs can return a short page even when more mounts follow.
      if (target === '/proc/self/mountinfo') {
        return await fsp.readFile(target, 'utf8');
      }
      const handle = await fsp.open(target, 'r');
      try {
        const buffer = Buffer.alloc(maxBytes);
        const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
        checkSignal(this.signal);
        return buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      checkSignal(this.signal);
      return null;
    }
  }

  /**
   * Reads the first bytes of many files in one batch (Rust `.d` files).
   * @param {string[]} files
   * @param {number} maxBytes
   * @returns {Promise<Map<string,string>>}
   */
  async readHeads(files, maxBytes = 4096) {
    const heads = new Map();
    for (const file of files) {
      const text = await this.readText(file, maxBytes);
      if (text !== null) {
        heads.set(file, text);
      }
    }
    return heads;
  }

  /** Another user's entry of a sticky shared directory such as /tmp is private by design. */
  async #foreignTempEntry(dir) {
    const io = this.options.fileFs ?? fsp;
    try {
      const [own, parent] = await Promise.all([
        io.lstat(dir),
        io.stat(path.dirname(dir)),
      ]);
      return (
        typeof process.getuid === 'function' &&
        own.uid !== process.getuid() &&
        (parent.mode & 0o1000) !== 0
      );
    } catch {
      return false;
    }
  }

  async list(dir, { discovery = false } = {}) {
    let names;
    try {
      names = await (this.options.fileFs ?? fsp).readdir(dir, {
        withFileTypes: true,
      });
    } catch (error) {
      if (['EACCES', 'EPERM'].includes(error.code)) {
        this.recordAccessError(dir, error, await this.#foreignTempEntry(dir));
      }
      return [];
    }
    const entries = await mapLimit(names, this.jobs, async (entry) => {
      const name = typeof entry === 'string' ? entry : entry.name;
      const full = path.join(dir, name);
      if (discovery && typeof entry !== 'string' && !entry.isDirectory()) {
        return { name, path: full, type: entryType(entry), mtimeMs: 0 };
      }
      const stats = await this.#lstat(full);
      if (!stats) {
        return null;
      }
      return {
        name,
        path: full,
        type: entryType(stats),
        size: stats.size,
        bytes: diskBytes(stats),
        mtimeMs: stats.mtimeMs,
        device: stats.dev,
      };
    });
    return entries.filter(Boolean);
  }

  /**
   * Disk usage like `du -s`: allocated blocks, each hard-linked inode
   * counted a single time, symlinks not followed. Also reports the newest
   * file mtime.
   */
  async usage(target, options) {
    return (await this.usageMany([target], options)).get(target) ?? null;
  }

  async statMany(targets) {
    const entries = await mapLimit(targets, this.jobs, async (target) => [
      target,
      await this.stat(target),
    ]);
    return new Map(entries.filter(([, stat]) => stat));
  }

  async rawUsage(target) {
    const root = await this.#lstat(target);
    if (!root) {
      return null;
    }
    const seen = new Set();
    const links = [];
    let bytes = 0;
    let apparentBytes = 0;
    let files = 0;
    let errors = 0;
    let newestMtimeMs = 0;
    const account = (stats, full) => {
      if (stats.nlink > 1 && !stats.isDirectory()) {
        const key = `${stats.dev}:${stats.ino}`;
        links.push(linkOf(stats, full));
        if (seen.has(key)) {
          return;
        }
        seen.add(key);
      }
      bytes += diskBytes(stats);
      apparentBytes += stats.size;
      if (!stats.isDirectory()) {
        files++;
        if (this.scanMetrics) {
          this.scanMetrics.filesSized++;
        }
        newestMtimeMs = Math.max(newestMtimeMs, stats.mtimeMs);
      }
    };
    account(root, target);
    const visit = async (dir) => {
      let names;
      try {
        names = await (this.options.fileFs ?? fsp).readdir(dir);
      } catch (error) {
        this.recordAccessError(dir, error);
        errors++;
        return [];
      }
      const children = await mapLimit(names, this.jobs, async (name) => {
        const full = path.join(dir, name);
        return [full, await this.#lstat(full)];
      });
      const subdirs = [];
      for (const [full, stats] of children) {
        if (!stats) {
          errors++;
          continue;
        }
        if (
          stats.dev !== root.dev ||
          (this.scanPolicy && !this.scanPolicy.allows(full))
        ) {
          continue;
        }
        account(stats, full);
        if (stats.isDirectory()) {
          subdirs.push(full);
        }
      }
      return subdirs;
    };
    let frontier = root.isDirectory() ? [target] : [];
    while (frontier.length > 0) {
      checkSignal(this.signal);
      // Directories are measured through the worker pool, never beyond it.
      const found = await mapLimit(frontier, this.jobs, visit);
      frontier = found.flat();
    }
    if (files === 0) {
      newestMtimeMs = root.mtimeMs;
    }
    return withLinkAccounting(
      { bytes, apparentBytes, files, errors, newestMtimeMs },
      links
    );
  }

  /**
   * Finds directories whose basename matches one of `globs`, without
   * descending into matches or into `skipNames`.
   * @returns {Promise<Array<{path: string, name: string, parent: string,
   *   siblings: Array<{name: string, type: string, mtimeMs: number}>}>>}
   */
  async findDirs(roots, { globs, maxDepth = 6, skipNames } = {}) {
    const results = [];
    await this.#walk(roots, maxDepth, skipNames, (dir, entries) => {
      const matched = new Set();
      let siblings = null;
      for (const entry of entries) {
        if (
          entry.type === 'dir' &&
          globs.some((glob) => matchesGlob(entry.name, glob))
        ) {
          siblings ??= entries.map(({ name, type, mtimeMs }) => ({
            name,
            type,
            mtimeMs,
          }));
          results.push({
            path: entry.path,
            name: entry.name,
            parent: dir,
            siblings,
          });
          matched.add(entry.name);
        }
      }
      return matched;
    });
    return results;
  }

  // Stop at each checkout or distribution. Its size already includes children.
  async findCheckouts(roots, maxDepth) {
    const found = [];
    await this.#walk(roots, maxDepth + 1, undefined, (dir, entries) => {
      const marker = entries.some(
        (e) => e.name === '.git' && ['file', 'dir'].includes(e.type)
      );
      const runtime =
        !marker &&
        /^node-v[0-9]/.test(path.basename(dir)) &&
        entries.some((e) => e.name === 'bin' && e.type === 'dir');
      if (!marker && !runtime) {
        return;
      }
      const depth = Math.min(
        ...roots
          .filter((root) => isWithin(dir, root, path))
          .map(
            (root) =>
              path.relative(root, dir).split(path.sep).filter(Boolean).length
          )
      );
      found.push({ path: dir, depth, runtime });
      return new Set(entries.map((e) => e.name));
    });
    return found;
  }

  indexedDirs(roots, globs, maxDepth) {
    return indexedDirectories(this, roots, globs, maxDepth);
  }

  /**
   * Finds regular files whose basename matches one of `names`.
   * @returns {Promise<string[]>}
   */
  async findFiles(roots, { names, maxDepth = 6, skipNames } = {}) {
    const results = [];
    await this.#walk(roots, maxDepth, skipNames, (_dir, entries) => {
      for (const entry of entries) {
        if (
          entry.type === 'file' &&
          names.some((glob) => matchesGlob(entry.name, glob))
        ) {
          results.push(entry.path);
        }
      }
      return new Set([
        'node_modules',
        'target',
        'vendor',
        '.venv',
        'venv',
        ...this.skipNames,
      ]);
    });
    return results;
  }

  /**
   * Breadth-first directory walk. `visit(dir, entries)` may return a set of
   * child names that must not be descended into.
   */
  async #walk(roots, maxDepth, skipNames, visit) {
    const skip = skipNames ? new Set(skipNames) : this.skipNames;
    const visited = new Set();
    let queue = await Promise.all(
      roots.map(async (root) => [root, 0, await this.deviceId(root)])
    );
    while (queue.length > 0) {
      checkSignal(this.signal);
      const children = await mapLimit(
        queue,
        this.jobs,
        async ([dir, depth, device]) => {
          if (visited.has(dir)) {
            return [];
          }
          visited.add(dir);
          const entries = [];
          for (const entry of await this.discoveryList(dir)) {
            if (
              entry.type !== 'dir' ||
              (entry.device ?? (await this.deviceId(entry.path))) === device
            ) {
              entries.push(entry);
            }
          }
          const pruned = visit(dir, entries) ?? new Set();
          if (depth + 1 >= maxDepth) {
            return [];
          }
          const next = [];
          for (const entry of entries) {
            if (
              entry.type === 'dir' &&
              !pruned.has(entry.name) &&
              !this.skipDiscoveryDirectory(dir, entry.name, skip) &&
              (entry.device ?? (await this.deviceId(entry.path))) === device
            ) {
              next.push([entry.path, depth + 1, device]);
            }
          }
          return next;
        }
      );
      queue = children.flat();
    }
  }

  skipDiscoveryDirectory(dir, name, skip = this.skipNames) {
    if (skip.has(name) || /\.photoslibrary$/i.test(name)) {
      return true;
    }
    const homes = this.options.homes ?? [this.currentHome];
    return (
      (['Music', 'Pictures', 'Movies'].includes(name) && homes.includes(dir)) ||
      (name === 'Volumes' && dir === this.path.parse(dir).root)
    );
  }

  async discoveryStat(dir) {
    let stats = await this.stat(dir);
    // Explicit roots may be aliases (for example /tmp on macOS). Child links
    // are never queued by the walker, so only an explicitly supplied root follows.
    if (stats?.type === 'symlink') {
      const resolved = await this.realPath(dir);
      stats = resolved ? await this.stat(resolved) : null;
    }
    return stats;
  }

  async discoveryList(dir) {
    checkSignal(this.signal);
    const stats = await this.discoveryStat(dir);
    if (!stats || stats.type !== 'dir') {
      return [];
    }
    const key = `list:${dir}`;
    const fingerprint = `${directoryFingerprint(stats)}:${JSON.stringify([this.scanPolicy?.exclude, this.scanPolicy?.pruned])}`;
    let entries = this.scanIndex?.get(key, fingerprint);
    if (entries) {
      this.scanMetrics.indexHits++;
    } else {
      const errors = this.accessErrors?.size ?? 0;
      entries = await this.list(dir, { discovery: true });
      if (
        (this.accessErrors?.size ?? 0) === errors &&
        !this.accessErrors?.has(dir)
      ) {
        this.scanIndex?.set(key, fingerprint, entries);
      }
    }
    // Stored metadata is a discovery hint; never accept external paths from it.
    const listing = entries
      .filter(
        (entry) => entry.name && this.path.basename(entry.name) === entry.name
      )
      .map((entry) => ({ ...entry, path: this.path.join(dir, entry.name) }))
      .filter(
        (entry) => !this.scanPolicy || this.scanPolicy.allows(entry.path)
      );
    // Mounts and link replacements need not change the parent's mtime.
    return (
      await mapLimit(listing, this.jobs, async (entry) => {
        if (entry.type !== 'dir') {
          return entry;
        }
        const fresh = await this.stat(entry.path);
        return fresh ? { ...entry, ...fresh } : null;
      })
    ).filter(Boolean);
  }

  async usageMany(targets, options) {
    const usages = await this.rawUsageMany(targets, options);
    return this.writableLayer
      ? this.writableLayer.measure(this, usages)
      : usages;
  }

  async rawUsageMany(targets, { mtime = true, cache = false } = {}) {
    const entries = await mapLimit(
      [...new Set(targets)],
      this.jobs,
      async (target) => [
        target,
        !this.writableLayer && cache
          ? await this.cachedUsage(target, mtime)
          : !mtime && !this.writableLayer
            ? await this.quickUsage(target)
            : await this.rawUsage(target),
      ]
    );
    return new Map(entries);
  }

  async cachedUsage(target, mtime) {
    const stats = await this.stat(target);
    if (!stats) {
      return null;
    }
    const key = `usage:${mtime}:${target}`;
    const fingerprint = `${directoryFingerprint(stats)}:${JSON.stringify([this.scanPolicy?.exclude, this.scanPolicy?.pruned])}`;
    const cached = this.scanIndex?.get(key, fingerprint, SIZE_MAX_AGE);
    if (cached) {
      this.scanMetrics.sizeCacheHits++;
      return { ...cached, estimated: true };
    }
    const usage = mtime
      ? await this.rawUsage(target)
      : await this.quickUsage(target);
    if (usage && !usage.errors) {
      this.scanIndex?.set(key, fingerprint, usage);
    }
    return usage;
  }

  /** Multi-link files below `target`, which `du` cannot attribute. */
  async #multiLinks(target) {
    const result = await this.run([
      'find',
      target,
      '-xdev',
      '!',
      '-type',
      'd',
      '-links',
      '+1',
      '-print0',
    ]);
    const files = result.stdout.split('\0').filter(Boolean);
    const stats = await mapLimit(files, this.jobs, async (file) => [
      file,
      await this.#lstat(file),
    ]);
    return stats
      .filter(([, entry]) => entry)
      .map(([file, entry]) => linkOf(entry, file));
  }

  async quickUsage(target) {
    const stats = await this.stat(target);
    if (!stats) {
      return null;
    }
    // du cannot enforce path-glob exclusions or detect a nested mount beneath a candidate.
    if (
      this.platform === 'win32' ||
      this.scanPolicy?.exclude.length ||
      this.scanPolicy?.mounts.some(
        (mount) =>
          mount.path !== '/' && mount.path.startsWith(`${target}${path.sep}`)
      )
    ) {
      return this.rawUsage(target);
    }
    const result = await this.run(['du', '-skx', target]);
    const match = /^\s*(\d+)\s/.exec(result.stdout);
    if (result.code !== 0 || !match) {
      return this.rawUsage(target);
    }
    const usage = withLinkAccounting(
      {
        bytes: Number(match[1]) * 1024,
        apparentBytes: Number(match[1]) * 1024,
        newestMtimeMs: 0,
        files: 0,
        errors: 0,
      },
      await this.#multiLinks(target)
    );
    if (this.scanMetrics) {
      this.scanMetrics.directoriesSized++;
    }
    return usage;
  }

  async readLink(target) {
    try {
      return await fsp.readlink(target);
    } catch {
      return null;
    }
  }

  async realPath(target) {
    try {
      return await fsp.realpath(target);
    } catch {
      return null;
    }
  }

  isRoot() {
    return Promise.resolve(process.getuid?.() === 0);
  }

  /**
   * Whether this user can write inside the parent of `target`, which is
   * what unlinking an entry under `target` needs. Root-owned prefixes such
   * as /home/linuxbrew fail this check for a normal user.
   * @param {string} target
   */
  parentWritable(target) {
    const parent = path.dirname(target);
    return (this.options.fileFs ?? fsp)
      .access(parent, fsConstants.W_OK)
      .then(() => true)
      .catch(() => false);
  }

  async remove(targets) {
    for (const target of targets) {
      try {
        await fsp.rm(target, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'EACCES' && error.code !== 'EPERM') {
          throw error;
        }
        // Read-only trees (Go module cache, some toolchains) need write
        // permission on directories before their entries can be unlinked.
        await makeWritable(target);
        await fsp.rm(target, { recursive: true, force: true });
      }
    }
  }

  async processes() {
    const selfPids = new Set([process.pid, process.ppid]);
    if (this.processInspector?.probeExecutor) {
      return (
        (await this.processInspector.processes())?.filter(
          (proc) => !selfPids.has(proc.pid)
        ) ?? null
      );
    }
    if (this.platform === 'linux') {
      return (await this.#linuxProcesses()).filter(
        (proc) => !selfPids.has(proc.pid)
      );
    }
    if (this.platform === 'win32') {
      const result = await this.run(['tasklist', '/fo', 'csv', '/nh']);
      return result.stdout
        .split(/\r?\n/)
        .map((line) => /^"([^"]+)","(\d+)"/.exec(line))
        .filter(Boolean)
        .map((m) => ({ pid: Number(m[2]), name: m[1].replace(/\.exe$/i, '') }))
        .filter((proc) => !selfPids.has(proc.pid));
    }
    const result = await this.run(['ps', '-axo', 'pid=,comm=']);
    const commands = new Map(
      (await this.run(['ps', '-axo', 'pid=,args='])).stdout
        .split('\n')
        .map((line) => /^\s*(\d+)\s+(.+)$/.exec(line))
        .filter(Boolean)
        .map((match) => [Number(match[1]), match[2]])
    );
    const cwds =
      this.platform === 'darwin'
        ? parseLsofCwds(
            (
              await this.run(['lsof', '-a', '-d', 'cwd', '-n', '-F', 'pn'], {
                timeoutMs: 30000,
              })
            ).stdout
          )
        : new Map();
    // A process may start programs from its PATH at any time without holding
    // them open (for example a release directory of an updated tool).
    const searchPaths =
      this.platform === 'darwin'
        ? parsePsSearchPaths(
            (await this.run(['ps', '-E', '-ww', '-axo', 'pid=,command=']))
              .stdout
          )
        : new Map();
    return result.stdout
      .split('\n')
      .map((line) => /^\s*(\d+)\s+(.+)$/.exec(line))
      .filter(Boolean)
      .map((m) => ({
        pid: Number(m[1]),
        name: path.basename(m[2].trim()),
        // macOS `comm` is the executable's full path.
        executable: m[2].trim(),
        cwd: cwds.get(Number(m[1])) ?? null,
        command: commands.get(Number(m[1])) ?? '',
        searchPath: searchPaths.get(Number(m[1])) ?? [],
      }))
      .filter((proc) => !selfPids.has(proc.pid));
  }

  async #linuxProcesses() {
    const io = this.options.procFs ?? fsp;
    this.mountNamespace = await io
      .readlink('/proc/self/ns/mnt')
      .catch(() => null);
    const pids = (await io.readdir('/proc')).filter((name) =>
      /^\d+$/.test(name)
    );
    const processes = [];
    for (const pid of pids) {
      checkSignal(this.signal);
      const base = `/proc/${pid}`;
      const stat = parseProcStat(
        await io.readFile(`${base}/stat`, 'utf8').catch(() => '')
      );
      if (stat.state === 'Z') {
        continue;
      }
      let name;
      try {
        name = (await io.readFile(`${base}/comm`, 'utf8')).trim();
      } catch {
        continue;
      }
      const cwd = await io.readlink(`${base}/cwd`).catch(() => null);
      const exe = await io.readlink(`${base}/exe`).catch(() => '');
      const cmdline = await io
        .readFile(`${base}/cmdline`, 'utf8')
        .catch(() => '');
      const environ = await io
        .readFile(`${base}/environ`, 'utf8')
        .catch(() => '');
      processes.push({
        pid: Number(pid),
        ...(await procIdentity(base, io)),
        name,
        startTime: stat.startTime,
        mountNamespace: await io.readlink(`${base}/ns/mnt`).catch(() => null),
        cwd,
        aliases: processAliases(exe, cmdline.split('\0')[0]),
        command: cmdline.replaceAll('\0', ' '),
        argv: cmdline.split('\0').filter(Boolean),
        searchPath: searchPathDirs(
          environ
            .split('\0')
            .find((entry) => entry.startsWith('PATH='))
            ?.slice('PATH='.length)
        ),
      });
    }
    return processes;
  }

  /**
   * Paths currently held open (fds, cwds, executables) by any process.
   * Returns null when the platform gives no reliable answer.
   * @returns {Promise<Set<string>|null>}
   */
  async openPaths({ strict = true } = {}) {
    try {
      let paths = await this.rawOpenPaths({ strict });
      if (strict) {
        paths = await this.#completeInspection(paths);
      }
      this.#processHint();
      return paths;
    } catch (error) {
      if (this.processInspector) {
        const paths = await this.processInspector.openPaths();
        this.probeDiagnostic = this.processInspector.probeDiagnostic;
        this.unreadableProcesses =
          this.processInspector.unreadableProcesses ?? [];
        this.#processHint();
        return paths;
      }
      this.probeDiagnostic = error.message;
      throw error;
    }
  }

  async #completeInspection(paths) {
    paths = await this.#inspectOwners(paths);
    if (this.unreadableProcesses?.length && this.processInspector) {
      const privileged = await this.processInspector.openPaths();
      if (privileged) {
        this.unreadableProcesses =
          this.processInspector.unreadableProcesses ?? [];
        paths = new Set([...(paths ?? []), ...privileged]);
      }
    }
    if (this.unreadableProcesses?.length) {
      const { OPEN_PATHS_SCRIPT } = await import('./shell.js');
      const elevated = await this.run([
        'sudo',
        '-n',
        'sh',
        '-c',
        OPEN_PATHS_SCRIPT,
      ]);
      if (elevated.code === 0) {
        paths = new Set(
          elevated.stdout.split('\n').filter((line) => line.startsWith('/'))
        );
        this.unreadableProcesses = [];
      }
    }
    return paths;
  }

  #processHint() {
    this.probeHint = inspectionHint(this.unreadableProcesses ?? []);
  }

  async #inspectOwners(paths) {
    if (!this.unreadableProcesses?.length || !(await this.isRoot())) {
      return paths;
    }
    const evidence = await retryProcessOwners(this.executor, {
      paths,
      unreadable: this.unreadableProcesses,
    });
    this.unreadableProcesses = evidence.unreadable;
    return evidence.paths;
  }

  async rawOpenPaths({ strict = true } = {}) {
    if (this.platform === 'linux') {
      const { paths, unreadable } = await procOpenPaths(
        this.options.procFs ?? fsp,
        this.signal
      );
      this.unreadableProcesses = strict ? unreadable : [];
      return paths;
    }
    if (this.platform === 'darwin') {
      const result = await this.run(['lsof', '-n', '-F', 'n'], {
        timeoutMs: 30000,
      });
      if (result.code !== 0 && !result.stdout) {
        return null;
      }
      // `-F` always prints the pid (`p`) before the files of a process.
      const paths = new Set();
      const owners = new Map();
      let pid = null;
      for (const line of result.stdout.split('\n')) {
        if (line.startsWith('p')) {
          pid = Number(line.slice(1));
        } else if (line.startsWith('n/')) {
          paths.add(line.slice(1));
          if (!owners.has(line.slice(1))) {
            owners.set(line.slice(1), pid);
          }
        }
      }
      this.openPathPids = owners;
      return paths;
    }
    return null;
  }

  run(argv, options) {
    return this.executor.run(argv, options);
  }

  /** `CFBundleIdentifier` of a macOS bundle, or null. */
  async bundleIdentifier(bundle) {
    if (this.platform !== 'darwin') {
      return null;
    }
    const plist = path.join(bundle, 'Contents', 'Info.plist');
    const text = await fsp.readFile(plist, 'utf8').catch(() => null);
    if (text === null) {
      return null;
    }
    if (!text.startsWith('bplist')) {
      return parseBundleIdentifier(text);
    }
    const result = await this.run(
      ['plutil', '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist],
      { timeoutMs: 10000 }
    ).catch(() => null);
    return result?.code === 0 ? result.stdout.trim() || null : null;
  }

  async which(command) {
    const dirs = (process.env.PATH ?? '').split(path.delimiter);
    const extensions =
      this.platform === 'win32'
        ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')
        : [''];
    for (const dir of dirs.filter(Boolean)) {
      for (const extension of extensions) {
        const stats = await this.#lstat(path.join(dir, command + extension));
        if (stats && !stats.isDirectory()) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Filesystem capacity of the volume holding `target`.
   * @returns {Promise<{total: number, free: number, used: number}|null>}
   */
  async diskUsage(target) {
    if (typeof fsp.statfs === 'function') {
      try {
        const stats = await fsp.statfs(target);
        const total = stats.blocks * stats.bsize;
        const free = stats.bavail * stats.bsize;
        const used = total - stats.bfree * stats.bsize;
        return { total, free, used };
      } catch {
        // Fall through to df.
      }
    }
    if (this.platform === 'win32') {
      return null;
    }
    const result = await this.run(['df', '-Pk', target]);
    return parseDf(result.stdout);
  }

  async deviceId(target) {
    try {
      return (await fsp.stat(target)).dev;
    } catch {
      return null;
    }
  }
}

/**
 * Parses POSIX `df -Pk` output.
 * @param {string} output
 */
export function parseDf(output) {
  const line = output.trim().split('\n').slice(1).join(' ');
  const fields = line.trim().split(/\s+/);
  if (fields.length < 4) {
    return null;
  }
  const total = Number(fields[1]) * 1024;
  const used = Number(fields[2]) * 1024;
  const free = Number(fields[3]) * 1024;
  if (![total, used, free].every(Number.isFinite)) {
    return null;
  }
  return { total, free, used };
}
