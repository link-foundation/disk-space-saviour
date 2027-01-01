import { itemSize } from '../env/hardlinks.js';
import { block } from '../items.js';

export function bytecodeCache(env, item) {
  return (
    item.rule === 'python-bytecode' &&
    env.path.basename(item.path) === '__pycache__'
  );
}

// PEP 3147 / 488. A name alone is insufficient, and neither end may be a link.
export async function bytecodePaths(env, dir, paths) {
  if ((await env.stat(dir))?.type !== 'dir') {
    return {
      paths: [],
      skipped: [],
      reason: 'bytecode directory disappeared or became a link',
    };
  }
  const sources = new Map();
  for (const file of paths) {
    const match =
      /^(.+)\.(?:cpython|pypy)-\d+t?(?:\.opt-[a-zA-Z0-9]+)?\.pyc$/.exec(
        env.path.basename(file)
      );
    if (match && env.path.dirname(file) === dir) {
      sources.set(file, env.path.join(env.path.dirname(dir), `${match[1]}.py`));
    }
  }
  const stats = await env.statMany([
    ...new Set([...paths, ...sources.values()]),
  ]);
  const verified = [];
  const skipped = [];
  for (const file of paths) {
    const type = stats.get(file)?.type;
    const source = sources.get(file);
    if (type === 'file' && source && stats.get(source)?.type === 'file') {
      verified.push(file);
    } else {
      const reason =
        type === 'symlink'
          ? 'bytecode symlink'
          : !source || type !== 'file'
            ? 'unexpected cache entry'
            : `orphaned bytecode: missing or non-regular source ${source}`;
      skipped.push({ path: file, reason });
    }
  }
  return {
    paths: verified,
    skipped,
    reason: verified.length ? null : 'no bytecode with verified sources',
  };
}

export async function selectBytecode(env, item) {
  const entries = await env.list(item.path);
  const { paths, skipped, reason } = await bytecodePaths(
    env,
    item.path,
    entries.map((e) => e.path)
  );
  item.kept = skipped;
  item.description = `Python bytecode with matching sources (${skipped.length} kept)`;
  if (reason) {
    item.action = { type: 'none' };
    block(item, reason);
    return;
  }
  const usages = await env.usageMany(paths);
  item.cacheBytes = item.bytes;
  Object.assign(item, itemSize([...usages]), {
    paths,
    action: { type: 'remove', paths },
    newestMtimeMs: Math.max(
      ...[...usages.values()].map((u) => u?.newestMtimeMs ?? 0)
    ),
  });
}
