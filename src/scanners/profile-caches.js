// Chromium on macOS mirrors the Application Support profile in Library/Caches.
// Keep verification and liveness identical for fixed paths and explicit roots.
const manager = 'package-registry-manager';
const partition = /[/\\]Partitions[/\\][^/\\]+$/;
const embedded =
  /[/\\]Library[/\\]Caches[/\\]package-registry-manager[/\\]browser-profile(?:-[^/\\]+)?[/\\](?:Default|Profile \d+)$/;
const firefox =
  /[/\\]Library[/\\]Caches[/\\]Firefox[/\\]Profiles[/\\][^/\\]+[/\\](?:startupCache|cache2)$/;

export function restrictedProfile(target) {
  return /[/\\](?:Partitions[/\\]|Library[/\\](?:Caches|Application Support)[/\\]package-registry-manager[/\\])/.test(
    target
  );
}

export function profileChecks(path, target) {
  const dir = path.dirname(target);
  if (firefox.test(target)) {
    return { profilePaths: [dir], busy: ['firefox', 'Firefox'] };
  }
  if (!['Cache', 'Code Cache'].includes(path.basename(target))) {
    return null;
  }
  if (partition.test(dir)) {
    const app = path.dirname(path.dirname(dir));
    return {
      profilePaths: [app],
      busy: ['Electron', 'electron', path.basename(app)],
    };
  }
  if (embedded.test(dir)) {
    const support = dir.replace(
      /([/\\]Library[/\\])Caches([/\\])/,
      '$1Application Support$2'
    );
    return {
      profilePaths: [dir, support],
      busy: [
        manager,
        'Package Registry Manager',
        'prm',
        'Chromium',
        'chromium',
        'chrome',
        'Google Chrome',
        'msedge',
        'Microsoft Edge',
        'Brave Browser',
      ],
    };
  }
  return null;
}

async function directories(env, target, count) {
  for (let i = 0; i < count; i++) {
    if ((await env.stat(target))?.type !== 'dir') {
      return false;
    }
    target = env.path.dirname(target);
  }
  return true;
}

async function marked(env, dir) {
  return (
    (await env.stat(env.path.join(dir, 'Preferences')))?.type === 'file' ||
    (await env.stat(env.path.join(dir, 'Local Storage')))?.type === 'dir'
  );
}

export async function verifiedProfile(env, target) {
  const checks = profileChecks(env.path, target);
  if (!checks) {
    return false;
  }
  if (firefox.test(target)) {
    return directories(env, target, 6);
  }
  const dir = env.path.dirname(target);
  if (partition.test(dir)) {
    return (await directories(env, target, 5)) && marked(env, dir);
  }
  if (!(await directories(env, target, 6))) {
    return false;
  }
  const support = checks.profilePaths[1];
  return (
    (await marked(env, dir)) ||
    ((await directories(env, support, 5)) && marked(env, support))
  );
}
