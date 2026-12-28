import { trace } from '../exec.js';
import { isWithin } from '../paths.js';

// .cache remains pruned from the project walk. List each cache once and
// probe only fixed paths under immediate tool directories, in batches.
export async function cachedCargo(env, roots, homes, maxDepth) {
  const candidates = [];
  for (const home of homes) {
    const cache = env.path.join(home, '.cache');
    if (
      !roots.some(
        (root) =>
          isWithin(cache, root, env.path) &&
          env.path.relative(root, cache).split(/[\\/]/).filter(Boolean).length +
            3 <=
            maxDepth
      )
    ) {
      continue;
    }
    if ((await env.stat(cache))?.type !== 'dir') {
      continue;
    }
    const tools = (await env.list(cache)).filter((e) => e.type === 'dir');
    const sources = tools.map((e) => env.path.join(cache, e.name, 'src'));
    const stats = await env.statMany(sources);
    const dirs = sources.filter((src) => stats.get(src)?.type === 'dir');
    const files = await env.statMany(
      dirs.flatMap((src) =>
        ['Cargo.toml', 'target'].map((name) => env.path.join(src, name))
      )
    );
    for (const parent of dirs) {
      const path = env.path.join(parent, 'target');
      if (
        files.get(path)?.type === 'dir' &&
        files.get(env.path.join(parent, 'Cargo.toml'))?.type === 'file'
      ) {
        candidates.push({ path, parent, name: 'target' });
      }
    }
    trace(
      'cached Cargo probe',
      cache,
      tools.length,
      'tools',
      dirs.length,
      'sources'
    );
  }
  return candidates;
}

// Repeat the fixed-path checks for explicit roots and before deleting any
// part of a cached build. Never follow a replacement checkout or manifest.
export async function validCachedCargo(env, src) {
  const { path } = env;
  const tool = path.dirname(src);
  const cache = path.dirname(tool);
  const target = path.join(src, 'target');
  const manifest = path.join(src, 'Cargo.toml');
  const dirs = [cache, tool, src, target];
  const stats = await env.statMany([...dirs, manifest]);
  const owner = stats.get(src)?.uid;
  if (
    !dirs.every((dir) => stats.get(dir)?.type === 'dir') ||
    stats.get(manifest)?.type !== 'file' ||
    ![tool, target, manifest].every((file) => stats.get(file)?.uid === owner)
  ) {
    return false;
  }
  return (await env.list(target)).some(({ name, type }) =>
    type === 'dir'
      ? ['debug', 'release'].includes(name)
      : type === 'file' && ['CACHEDIR.TAG', '.rustc_info.json'].includes(name)
  );
}

export function cachedSource(src) {
  return /[/\\]\.cache[/\\][^/\\]+[/\\]src$/.test(src);
}
