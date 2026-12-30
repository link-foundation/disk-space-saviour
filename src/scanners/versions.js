import { scanItems } from '../env/scope.js';
import { formatBytes } from '../units.js';
/**
 * Toolchain versions installed by version managers (nvm, pyenv, rbenv,
 * SDKMAN!, rustup, elan, ghcup, opam, swiftly, VS Code Server).
 *
 * Kept: the manager's default and alias targets, versions pinned by any
 * project below the scan roots, the newest install of each group, and
 * anything a running process executes from (checked by the liveness probe).
 * Everything else is reported as `moderate`, and blocked while it holds
 * data that reinstalling the version would not bring back (pyenv virtual
 * environments, globally installed npm packages).
 */

import {
  VERSION_RULES,
  compareVersions,
  versionMatches,
} from '../rules/versions.js';
import { block, makeItem } from '../items.js';
import { expandGlobPath, expandRulePath } from '../paths.js';
import { scanTimeBusy, resolvePaths } from './common.js';
import { configuredPattern } from '../env/cache-roots.js';
import { targetedRules } from './global.js';

async function installDirs(env, rule, home) {
  const dirs = [];
  for (const pattern of rule.dirs) {
    const expanded = expandRulePath(configuredPattern(env, home, pattern), {
      home,
      pathApi: env.path,
    });
    const candidates = await expandGlobPath(env, expanded);
    const stats = await env.statMany(candidates);
    for (const candidate of candidates) {
      const name = env.path.basename(candidate);
      if (
        (rule.exclude ?? []).includes(name) ||
        (rule.hashReleases && !/^[a-f0-9]{8,128}$/i.test(name))
      ) {
        continue;
      }
      if (
        !(rule.installTypes ?? ['dir']).includes(stats.get(candidate)?.type)
      ) {
        continue;
      }
      if (
        rule.selfMarker &&
        !(await env.exists(env.path.join(candidate, rule.selfMarker)))
      ) {
        continue;
      }
      dirs.push(candidate);
    }
  }
  return dirs;
}

async function aliasRefs(env, aliasDir) {
  const refs = [];
  const pending = [aliasDir];
  while (pending.length > 0) {
    for (const entry of await env.list(pending.shift())) {
      if (entry.type === 'dir') {
        pending.push(entry.path);
      } else {
        refs.push(
          ...((await env.readText(entry.path, 4096)) ?? '').split(/\s+/)
        );
      }
    }
  }
  return refs.filter(Boolean);
}

function linkRefs(target) {
  if (!target) {
    return [];
  }
  const refs = [target.split(/[\\/]/).filter(Boolean).pop()];
  const inside = /(?:^|\/)ghc\/([^/]+)\/bin/.exec(target);
  if (inside) {
    refs.push(inside[1]);
  }
  return refs;
}

/**
 * Versions a manager itself marks as default, aliased or current.
 * @returns {Promise<string[]>}
 */
async function managerRefs(env, rule, home, installs) {
  const expand = (pattern) =>
    expandRulePath(configuredPattern(env, home, pattern), {
      home,
      pathApi: env.path,
    });
  const refs = [];
  for (const source of rule.defaults ?? []) {
    const text = await env.readText(expand(source.path), 65536);
    refs.push(...source.parse(text));
  }
  if (rule.aliasDir) {
    refs.push(...(await aliasRefs(env, expand(rule.aliasDir))));
  }
  for (const link of rule.defaultLinks ?? []) {
    const target = await env.readLink(expand(link));
    refs.push(...linkRefs(target));
    if (rule.linkVersion) {
      refs.push(rule.linkVersion(target));
    }
  }
  if (rule.currentLink) {
    const parents = new Set(installs.map((dir) => env.path.dirname(dir)));
    for (const parent of parents) {
      const target = await env.readLink(
        env.path.join(parent, rule.currentLink)
      );
      const name = linkRefs(target)[0];
      if (name) {
        refs.push(rule.versionOf(env.path.join(parent, name)));
      }
    }
  }
  return refs.filter(Boolean);
}

/**
 * Versions pinned by project files (`.nvmrc`, `rust-toolchain.toml`, ...)
 * below the roots, per rule id.
 * @returns {Promise<Map<string, string[]>>}
 */
export async function projectPins(env, roots, rules, maxDepth) {
  const byName = new Map();
  for (const rule of rules) {
    for (const [name, parse] of Object.entries(rule.projectFiles ?? {})) {
      byName.set(name, [...(byName.get(name) ?? []), { rule, parse }]);
    }
  }
  const pins = new Map(rules.map((rule) => [rule.id, []]));
  if (byName.size === 0 || roots.length === 0) {
    return pins;
  }
  const files = await env.findFiles(roots, {
    names: [...byName.keys()],
    maxDepth,
  });
  const heads = await env.readHeads(files, 16384);
  for (const file of files) {
    for (const { rule, parse } of byName.get(env.path.basename(file)) ?? []) {
      pins.get(rule.id).push(...parse(heads.get(file)).filter(Boolean));
    }
  }
  return pins;
}

function newestInstalls(env, rule, installs, usages) {
  if (rule.hashReleases) {
    // All hashes belong to one runtime. Keep ties and unknown timestamps.
    const times = installs.map((dir) => usages.get(dir)?.newestMtimeMs ?? 0);
    const latest = Math.max(...times);
    return new Set(installs.filter((_, i) => !times[i] || times[i] === latest));
  }
  const groups = new Map();
  for (const dir of installs) {
    const name = rule.versionOf?.(dir) ?? env.path.basename(dir);
    const family =
      /^([a-z][a-z_-]*?)(?=\d|[-=]|$)/i.exec(name)?.[1] ?? 'release';
    const parent = `${env.path.dirname(dir)}\0${family}`;
    groups.set(parent, [...(groups.get(parent) ?? []), dir]);
  }
  const newest = new Set();
  const versionOf = rule.versionOf ?? ((dir) => env.path.basename(dir));
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) =>
      rule.newestBy === 'mtime'
        ? (usages.get(b)?.newestMtimeMs ?? 0) -
          (usages.get(a)?.newestMtimeMs ?? 0)
        : compareVersions(versionOf(b), versionOf(a))
    );
    newest.add(sorted[0]);
  }
  return newest;
}

/**
 * Follows a chain of manager aliases (`default` -> `lts/iron` -> `v20.20.2`).
 * An LTS alias also keeps its release line: nvm records the newest remote
 * release there, which may not be the one installed.
 * @returns {Promise<string[]>}
 */
async function resolveAlias(env, aliasDir, ref) {
  const refs = [ref];
  let current = ref;
  for (let hop = 0; hop < 8 && !/^v?\d/.test(current); hop++) {
    if (current.split('/').some((part) => part === '..' || part === '')) {
      break;
    }
    const text = await env.readText(env.path.join(aliasDir, current), 4096);
    const next = (text ?? '').split(/\s+/).find(Boolean);
    if (!next || refs.includes(next)) {
      break;
    }
    refs.push(next);
    current = next;
  }
  if (ref.startsWith('lts/') && /^v?\d/.test(current)) {
    refs.push(current.replace(/^v?(\d+).*$/, 'v$1'));
  }
  return refs;
}

async function resolveAliases(env, rule, home, refs) {
  if (!rule.aliasDir) {
    return refs;
  }
  const aliasDir = expandRulePath(configuredPattern(env, home, rule.aliasDir), {
    home,
    pathApi: env.path,
  });
  const resolved = [];
  for (const ref of refs) {
    resolved.push(...(await resolveAlias(env, aliasDir, ref)));
  }
  return [...new Set(resolved)];
}

/**
 * Installs that the refs keep. With `refsPickNewest` a ref keeps only the
 * newest install it matches, as nvm resolves `20` to the newest 20.x.
 * @returns {Set<string>}
 */
function referencedInstalls(rule, installs, refs, versionOf) {
  const kept = new Set();
  for (const ref of refs) {
    const matching = installs
      .filter((dir) => versionMatches(versionOf(dir), ref))
      .sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
    for (const dir of rule.refsPickNewest ? matching.slice(0, 1) : matching) {
      kept.add(dir);
    }
  }
  return kept;
}

/**
 * Global packages a user installed into a version (`npm install -g`) go
 * with it, so the item names them. Packages bundled with the runtime and
 * caches installed again on demand (`rule.globalPackages.regenerable`) are
 * not named. A package that is running keeps the version through the
 * process checks: its binary, arguments or PATH entry lies inside.
 */
async function noteGlobalPackages(env, rule, dir, item) {
  if (!rule.globalPackages) {
    return;
  }
  const names = [];
  const root = env.path.join(dir, rule.globalPackages.dir);
  for (const entry of await env.list(root)) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    if (!entry.name.startsWith('@')) {
      names.push(entry.name);
      continue;
    }
    const scoped = await env.list(entry.path);
    names.push(...scoped.map((child) => `${entry.name}/${child.name}`));
  }
  const own = names
    .filter((name) => !rule.globalPackages.regenerable(name))
    .sort();
  if (own.length > 0) {
    const shown = own.slice(0, 5).join(', ');
    const more = own.length > 5 ? ` and ${own.length - 5} more` : '';
    item.globalPackages = own;
    item.reason += `; also removes its global packages: ${shown}${more}`;
  }
}

/**
 * Lock files a manager writes for every running process of a version
 * (`rule.locks`, `{version}` replaced). A version stays while its lock names
 * a live process, and while the lock or the process list cannot be read.
 */
async function blockLiveLock(context, rule, home, version, item) {
  if (!rule.locks) {
    return;
  }
  const { env } = context;
  const file = expandRulePath(rule.locks.replace('{version}', version), {
    home,
    pathApi: env.path,
  });
  if (!(await env.exists(file))) {
    return;
  }
  let pid = null;
  try {
    pid = JSON.parse((await env.readText(file)) ?? '').pid;
  } catch {
    pid = null;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    block(item, `${rule.manager} lock ${file} cannot be read`);
    return;
  }
  context.lockProcesses ??= env.processes().catch(() => null);
  const processes = await context.lockProcesses;
  if (!processes) {
    block(item, `cannot verify the process holding ${file}`);
  } else if (processes.some((proc) => proc.pid === pid)) {
    block(item, `locked by running ${rule.manager} (pid ${pid}, ${file})`);
  }
}

async function blockPyenvEnvironments(env, rule, dir, item) {
  if (rule.id !== 'pyenv-python') {
    return;
  }
  if ((await env.list(env.path.join(dir, 'envs'))).length > 0) {
    block(item, 'contains pyenv virtual environments');
  }
}

/** Says which installs stay and why, since kept versions are not items. */
function noteKeptVersions(context, rule, installs, usages, versionOf, sets) {
  const describe = (dirs) => dirs.map(versionOf).join(', ');
  const pinned = installs.filter((dir) => sets.referenced.has(dir));
  const newest = installs.filter(
    (dir) => sets.newest.has(dir) && !sets.referenced.has(dir)
  );
  if (pinned.length + newest.length === 0) {
    return;
  }
  const bytes = [...pinned, ...newest].reduce(
    (sum, dir) => sum + (usages.get(dir)?.bytes ?? 0),
    0
  );
  const groups = [
    pinned.length && `default or pinned by a project: ${describe(pinned)}`,
    newest.length && `newest: ${describe(newest)}`,
  ].filter(Boolean);
  context.env.scanNotes?.push(
    `${rule.manager}: kept ${formatBytes(bytes)} (${groups.join('; ')})`
  );
}

async function ruleItems(context, rule, home, pins) {
  const { env } = context;
  const installs = await installDirs(env, rule, home);
  rememberInstalls(env, installs, rule);
  if (installs.length < 2) {
    return [];
  }
  if (rule.protectAll) {
    return [];
  }
  const refs = await resolveAliases(env, rule, home, [
    ...(await managerRefs(env, rule, home, installs)),
    ...pins,
  ]);
  const usages = await env.usageMany(installs, {
    cache: !context.options.freshSizes && !context.options.explicitAge,
  });
  await resolvePaths(context, installs);
  const newest = newestInstalls(env, rule, installs, usages);
  const versionOf = rule.versionOf ?? ((dir) => env.path.basename(dir));
  const referenced = referencedInstalls(rule, installs, refs, versionOf);
  noteKeptVersions(context, rule, installs, usages, versionOf, {
    newest,
    referenced,
  });
  const items = scanItems(context);
  for (const dir of installs) {
    const version = versionOf(dir);
    if (newest.has(dir) || referenced.has(dir)) {
      continue;
    }
    const usage = usages.get(dir) ?? {};
    const item = makeItem(env, {
      rule: rule.id,
      kind: 'toolchain',
      ecosystem: rule.ecosystem,
      description: `${rule.description} ${version}`,
      path: dir,
      bytes: usage.bytes ?? 0,
      sizeEstimated: Boolean(usage.estimated),
      newestMtimeMs: usage.newestMtimeMs ?? 0,
      tier: 'moderate',
      reason: `not the ${rule.manager} default, not pinned by a scanned project, not the newest`,
      checks: { busy: rule.busy ?? [], cwd: dir, mtime: true },
      recheck: rule.recheck
        ? { type: 'version', home }
        : rule.id === 'pyenv-python'
          ? { type: 'pyenv-envs' }
          : null,
    });
    await blockPyenvEnvironments(env, rule, dir, item);
    await noteGlobalPackages(env, rule, dir, item);
    await blockLiveLock(context, rule, home, version, item);
    const busy = await scanTimeBusy(context, item);
    if (busy) {
      block(item, `busy: ${busy}`);
    }
    items.push(item);
  }
  return items;
}

/**
 * Scans version manager installs.
 * @returns {Promise<object[]>} report items
 */
export async function scanVersions(
  context,
  {
    rules = targetedRules(context.options.only, VERSION_RULES) ?? VERSION_RULES,
  } = {}
) {
  const { env, options } = context;
  const homes = options.homes ?? (await env.homeDirs());
  const pins = await projectPins(
    env,
    options.roots ?? [],
    rules,
    options.maxDepth ?? 6
  );
  const items = scanItems(context);
  for (const rule of rules) {
    for (const home of homes) {
      items.push(...(await ruleItems(context, rule, home, pins.get(rule.id))));
    }
  }
  return items;
}

function rememberInstalls(env, installs, rule) {
  for (const path of installs) {
    env.scanScope?.recognized?.push({ path, rule: rule.id });
  }
}
