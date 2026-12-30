/** Mounted host filesystems. Docker storage has its own accounting. */
import path from 'node:path';
import { trace } from './exec.js';
import { parseMountInfo } from './env/policy.js';
import { tierTotals } from './items.js';
import { isWithin } from './paths.js';

const DATA = '/System/Volumes/Data';

/** A bind of a directory or file is not another disk. Btrfs subvolumes
 * can have a non-root filesystem root and their own device number. */
export function localDrives(mounts) {
  const devices = new Map();
  const visible = new Map(mounts.map((mount) => [mount.path, mount]));
  for (const mount of visible.values()) {
    const { source, type, device, root } = mount;
    if (
      mount.path !== '/' &&
      (!source.startsWith('/dev/') ||
        /^\/dev\/loop\d/.test(source) ||
        (root && root !== '/' && type !== 'btrfs'))
    ) {
      continue;
    }
    const key = device ?? source;
    const previous = devices.get(key);
    if (
      !previous ||
      mount.path === '/' ||
      (previous.path !== '/' && previous.readonly && !mount.readonly)
    ) {
      devices.set(key, mount);
    }
  }
  return [...devices.values()].sort((a, b) => a.path.length - b.path.length);
}

async function systemMounts(env) {
  if (env.platform === 'win32') {
    const result = await env.run([
      'powershell.exe',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -in "Fixed","Removable" } | ForEach-Object { $_.Name }',
    ]);
    return result.stdout
      .split(/\r?\n/)
      .filter((line) => /^[a-z]:\\$/i.test(line))
      .map((drive) => ({ path: drive, source: drive }));
  }
  if (env.platform === 'darwin') {
    const result = await env.run(['mount']);
    return result.stdout.split('\n').flatMap((line) => {
      const match = /^(\S+) on (\/.*) \(([^)]+)\)$/.exec(line);
      return match
        ? [
            {
              source: match[1],
              path: match[2],
              readonly: match[3].includes('read-only'),
            },
          ]
        : [];
    });
  }
  // POSIX columns, local filesystems only. Keep spaces in the mount point.
  const result = await env.run(['df', '-Plk']);
  return result.stdout.split('\n').flatMap((line) => {
    const match = /^(\S+)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(\/.*)$/.exec(line);
    return match ? [{ source: match[1], path: match[2] }] : [];
  });
}

export async function discoverDrives(env) {
  let mounts = env.scanPolicy?.mounts;
  try {
    if (!mounts && env.platform === 'linux') {
      mounts = parseMountInfo(await env.readText('/proc/self/mountinfo'));
    }
    if (!mounts?.length) {
      mounts = await systemMounts(env);
    }
  } catch (error) {
    trace('mount discovery failed', error.message);
  }
  const drives =
    env.platform === 'win32' ? (mounts ?? []) : localDrives(mounts ?? []);
  trace(
    'mounted drives',
    drives.map((drive) => drive.path)
  );
  return drives.map(({ path: mount, source, readonly }) => ({
    path: mount,
    source,
    readonly: Boolean(readonly),
    auxiliary:
      env.platform === 'darwin' &&
      mount.startsWith('/System/Volumes/') &&
      mount !== DATA,
  }));
}

/** Longest component prefix wins. macOS exposes Data through firmlinks. */
export function driveFor(drives, target, platform) {
  const api = platform === 'win32' ? path.win32 : path.posix;
  if (!target || !api.isAbsolute(target)) {
    return null;
  }
  let best = null;
  for (const drive of drives) {
    if (
      (!best || drive.path.length > best.path.length) &&
      isWithin(target, drive.path, api)
    ) {
      best = drive;
    }
  }
  if (platform === 'darwin' && best?.path === '/' && target !== '/') {
    return drives.find((drive) => drive.path === DATA) ?? best;
  }
  return best;
}

export async function measureDrives(env, drives) {
  for (const drive of drives) {
    try {
      drive.disk = await env.diskUsage(drive.path);
    } catch (error) {
      trace('drive capacity unavailable', drive.path, error.message);
      drive.disk = null;
    }
  }
}

/** Keep the same tier, consent and blocker semantics as the combined scan.
 * A multi-volume action cannot safely be charged to its first path. */
export function scanDrives(env, drives, items) {
  const groups = new Map(drives.map((drive) => [drive, []]));
  for (const item of items) {
    if (item.env !== env.id) {
      continue;
    }
    groups.get(itemDrive(drives, item, env.platform))?.push(item);
  }
  for (const [drive, group] of groups) {
    drive.projectStatus = driveStatus(env, drives, drive);
    drive.fixedLocations = group.filter(
      (item) => item.scanner === 'global'
    ).length;
    drive.status =
      group.length &&
      ['not searched', 'not-searched'].includes(drive.projectStatus)
        ? 'selected paths'
        : drive.projectStatus;
    drive.totals = tierTotals(group);
  }
}

export function driveWarnings(drives, options, command) {
  if (!drives.length) {
    return [
      'Could not enumerate mounted drives. Coverage is limited to the usual roots.',
    ];
  }
  const missing = drives.filter(
    (drive) =>
      !drive.auxiliary &&
      !drive.readonly &&
      ['not searched', 'not-searched'].includes(drive.status)
  );
  if (!options.allDrives && missing.length) {
    return [
      `Outside the search: ${missing.map((d) => d.path).join(', ')}. Run dss ${command} --all-drives to include them.`,
    ];
  }
  return [];
}

function driveStatus(env, drives, drive) {
  if (drive.auxiliary) {
    return 'auxiliary';
  }
  const roots = env.scanScope?.roots ?? [];
  const exact = roots.find((root) => root.path === drive.path);
  const partial = roots.some(
    (root) =>
      root.status === 'searched' &&
      driveFor(drives, root.path, env.platform) === drive
  );
  return drive.readonly
    ? 'pruned'
    : (exact?.status ?? (partial ? 'selected paths' : 'not searched'));
}

export function driveRoots(options, drives) {
  return options.allDrives && drives.length
    ? drives
        .filter((drive) => !drive.readonly && !drive.auxiliary)
        .map((drive) => drive.path)
    : options.roots;
}

export function itemDrive(drives, item, platform) {
  const targets = item.paths?.length
    ? item.paths
    : [item.action?.volume ?? item.path];
  const owner = driveFor(drives, targets[0], platform);
  return targets.every((target) => driveFor(drives, target, platform) === owner)
    ? owner
    : null;
}
