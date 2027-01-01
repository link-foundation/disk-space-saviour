import { isWithin } from '../paths.js';
import { containerExecutor } from '../exec.js';
import { DockerCli } from './cli.js';

// A changed directory can contain any number of immutable children. Only an
// added root proves that *all* of its contents belong to this container.
export function desktopUsage(env, usages, container, diff) {
  const added = new Set();
  const changed = new Set();
  for (const line of diff.split('\n')) {
    if (line.startsWith('A ')) {
      added.add(line.slice(2));
    } else if (line) {
      changed.add(line.slice(2));
    }
  }
  const result = new Map();
  for (const [target, usage] of usages) {
    const overlaps = (path) =>
      isWithin(target, path, env.path) || isWithin(path, target, env.path);
    const mount = container.Mounts.find((m) => overlaps(m.Destination));
    const totalBytes = usage.allocatedBytes ?? usage.bytes;
    let reason;
    if (env.scanPolicy && !env.scanPolicy.mounts.some((m) => m.path === '/')) {
      reason = 'Docker Desktop VM requires readable mountinfo';
    } else if (mount) {
      reason = `overlaps Docker ${mount.Type} mount ${mount.Destination}`;
    } else if (['/var/lib/docker', '/var/lib/containerd'].some(overlaps)) {
      reason = 'nested container runtime storage';
    } else if (usage.errors || usage.files > 100000) {
      reason = 'incomplete or oversized writable tree';
    } else if (
      !added.has(target) ||
      [...changed].some((path) => isWithin(path, target, env.path))
    ) {
      if (
        ![...added, ...changed].some((path) => isWithin(path, target, env.path))
      ) {
        result.set(target, {
          ...usage,
          bytes: 0,
          allocatedBytes: 0,
          totalBytes,
          imageBytes: totalBytes,
          links: [],
        });
        continue;
      }
      reason =
        'Docker diff cannot prove an added root (mixed image and writable data)';
    }
    result.set(
      target,
      reason
        ? {
            ...usage,
            bytes: 0,
            allocatedBytes: 0,
            links: [],
            totalBytes,
            imageBytes: 0,
            sizeUnknown: true,
            layerReason: reason,
          }
        : { ...usage, totalBytes, imageBytes: 0 }
    );
  }
  return result;
}

// Reconnect each hop by full ID, including the daemon behind a mounted socket.
export async function chainBlocker(base, chain) {
  let executor = base;
  for (const link of chain) {
    const docker = new DockerCli(executor);
    const info = await docker.info().catch(() => null);
    if (!link.daemonId || info?.ID !== link.daemonId) {
      return 'Docker daemon ID changed or unavailable';
    }
    const [current] = await docker.inspect([link.containerId]).catch(() => []);
    if (
      current?.Id !== link.containerId ||
      current.State?.Status !== 'running'
    ) {
      return 'container ID changed or no longer running';
    }
    executor = containerExecutor(executor, link.containerId);
  }
  return null;
}

// A lower bound for mixed roots. Never feed this into the removal estimate.
export async function addedFiles(env, measured, diff, container) {
  const roots = [...measured].filter(([, u]) =>
    u.layerReason?.startsWith('Docker diff cannot')
  );
  if (
    !roots.length ||
    !env.statMany ||
    !env.scanPolicy?.mounts?.some((m) => m.path === '/')
  ) {
    return;
  }
  const mounts = [
    ...container.Mounts.map((m) => m.Destination),
    ...env.scanPolicy.mounts.map((m) => m.path).filter((p) => p !== '/'),
  ];
  const inside = (file, root) => isWithin(file, root, env.path);
  const candidates = new Set();
  for (const line of diff.split('\n')) {
    if (!line.startsWith('A /')) {
      continue;
    }
    const file = line.slice(2);
    if (
      env.path.normalize(file) !== file ||
      /[\r\t]/.test(file) ||
      mounts.some((m) => inside(file, m))
    ) {
      continue;
    }
    if (roots.some(([root]) => inside(file, root) && file !== root)) {
      candidates.add(file);
    }
  }
  if (!candidates.size) {
    return;
  }
  // stat does not follow the final link, but it can cross a linked ancestor.
  const inventory = new Set(candidates);
  for (const file of candidates) {
    let parent = env.path.dirname(file);
    while (parent !== '/' && !inventory.has(parent)) {
      inventory.add(parent);
      if (inventory.size > 100000) {
        return;
      }
      parent = env.path.dirname(parent);
    }
  }
  const stats = await env.statMany([...inventory]).catch(() => new Map());
  const canonical = (file) => {
    for (let p = env.path.dirname(file); p !== '/'; p = env.path.dirname(p)) {
      if (stats.get(p)?.type !== 'dir') {
        return false;
      }
    }
    return true;
  };
  for (const [root, usage] of roots) {
    const seen = new Set();
    usage.writableDescendants = [];
    usage.provenBytes = 0;
    for (const file of candidates) {
      const stat = stats.get(file);
      if (
        !inside(file, root) ||
        stat?.type !== 'file' ||
        !canonical(file) ||
        stat.nlink !== 1 ||
        !stat.inode ||
        seen.has(stat.inode) ||
        !Number.isSafeInteger(stat.bytes) ||
        stat.bytes < 0
      ) {
        continue;
      }
      seen.add(stat.inode);
      usage.writableDescendants.push({ path: file, bytes: stat.bytes });
      usage.provenBytes += stat.bytes;
    }
  }
}
