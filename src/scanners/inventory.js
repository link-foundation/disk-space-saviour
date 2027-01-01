import { block, makeItem } from '../items.js';
import { isWithin } from '../paths.js';
import { scanTimeBusy } from './common.js';

export const INVENTORY_RULES = [
  {
    id: 'cached-tool-sources',
    ecosystem: 'git',
    directoryOnly: true,
    description: 'Cached tool source checkout',
    paths: ['~/.cache/*/src', '~/Library/Caches/*/src'],
    reportOnly: true,
    reason: 'remote recovery unverified: cached source and local refs retained',
  },
  {
    id: 'temp-node-runtimes',
    ecosystem: 'node',
    scope: 'tmp',
    directoryOnly: true,
    description: 'Extracted temporary Node.js runtime',
    paths: ['{TMP}/node-v*', '{TMP}/*/node-v*'],
    reportOnly: true,
    reason: 'runtime origin and recovery unverified: retain installed tools',
  },
];

export async function inventoryMatch(env, rule, target) {
  if (rule.id === 'cached-tool-sources') {
    return (
      env.kind === 'host' &&
      ['dir', 'file'].includes(
        (await env.stat(env.path.join(target, '.git')))?.type
      )
    );
  }
  if (rule.id !== 'temp-node-runtimes') {
    return true;
  }
  const parent = env.path.basename(env.path.dirname(target));
  return (
    /^node-v\d+\.\d+\.\d+-(?:darwin|linux|freebsd|aix)-[\w-]+$/.test(
      env.path.basename(target)
    ) &&
    !/^(?:\.?nvm|fnm|volta|versions|node-versions|asdf|mise)$/i.test(parent) &&
    (await env.stat(env.path.join(target, 'bin')))?.type === 'dir' &&
    (await env.stat(env.path.join(target, 'bin/node')))?.type === 'file'
  );
}

async function runtimeBlockers(env, item) {
  const root = item.path;
  const realRoot = await env.realPath(root);
  const bin = env.path.join(root, 'bin');
  item.checks.executables = [env.path.join(bin, 'node')];
  const dirs = [bin];
  const lib = env.path.join(root, 'lib');
  const libType = (await env.stat(lib))?.type;
  if (libType === 'dir') {
    dirs.push(env.path.join(lib, 'node_modules'));
  }
  if (libType === 'symlink') {
    block(item, `linked runtime library: ${lib}`);
  }
  for (const dir of dirs) {
    const type = (await env.stat(dir))?.type;
    if (type === 'symlink') {
      block(item, `linked global installation: ${dir}`);
    }
    if (type !== 'dir') {
      continue;
    }
    for (const entry of await env.list(dir)) {
      if (
        !['npm', 'corepack', ...(dir === bin ? ['node', 'npx'] : [])].includes(
          entry.name
        )
      ) {
        block(item, `custom global install: ${entry.path}`);
      }
      if (entry.type === 'symlink') {
        const destination = await env.realPath(entry.path);
        if (
          !destination ||
          !realRoot ||
          !isWithin(destination, realRoot, env.path)
        ) {
          block(item, `external or unresolved link: ${entry.path}`);
        }
      }
    }
  }
}

export async function inventoryBlockers(context, item) {
  const { env, git, liveness } = context;
  if (item.rule === 'temp-node-runtimes') {
    await runtimeBlockers(env, item);
  } else {
    for (const reason of await git.checkoutBlockers(item.path)) {
      block(item, reason);
    }
  }
  for (const proc of liveness?.processList() ?? []) {
    if (
      [proc.cwd, proc.executable].some(
        (p) => p && isWithin(p, item.path, env.path)
      )
    ) {
      block(item, `active consumer: ${proc.name} (pid ${proc.pid})`);
    }
  }
}

export async function temporaryInventory(context, items) {
  const { env, options } = context;
  if (!options.tempProjects || env.kind !== 'host' || !env.findCheckouts) {
    return;
  }
  for (const { path, depth, runtime } of await env.findCheckouts(
    options.roots,
    options.maxDepth
  )) {
    const rule = runtime
      ? INVENTORY_RULES[1]
      : {
          id: 'temp-git-clones',
          ecosystem: 'git',
          description: 'Temporary Git checkout',
          reason: 'remote recovery unverified: inventory only',
        };
    if (runtime && !(await inventoryMatch(env, rule, path))) {
      continue;
    }
    const usage = await env.usage(path);
    if (!usage || usage.bytes < options.minSizeBytes) {
      continue;
    }
    const item = makeItem(env, {
      rule: rule.id,
      ecosystem: rule.ecosystem,
      kind: 'leftover',
      path,
      discoveryDepth: depth,
      bytes: usage.bytes,
      newestMtimeMs: usage.newestMtimeMs,
      description: `${rule.description} (depth ${depth}, occupied space)`,
      action: { type: 'none' },
      reason: rule.reason,
    });
    block(item, rule.reason);
    await inventoryBlockers(context, item);
    const busy = await scanTimeBusy(context, item);
    if (busy) {
      block(item, `busy: ${busy}`);
    }
    items.push(item);
  }
}
