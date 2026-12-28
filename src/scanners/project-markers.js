import { cachedSource, validCachedCargo } from './cached-cargo.js';
import { restrictedProfile, verifiedProfile } from './profile-caches.js';
import { CACHE_LEAVES, ROOT_CACHES } from '../rules/apps.js';

const has = (entries, name, type) =>
  entries.some((entry) => entry.name === name && entry.type === type);

function profile(entries) {
  return (
    has(entries, 'Preferences', 'file') || has(entries, 'Local Storage', 'dir')
  );
}

async function chromium(env, candidate) {
  if (restrictedProfile(candidate.path)) {
    return verifiedProfile(env, candidate.path);
  }
  const { name, parent, siblings } = candidate;
  if (CACHE_LEAVES.includes(`Service Worker/${name}`)) {
    return (
      env.path.basename(parent) === 'Service Worker' &&
      profile(await env.list(env.path.dirname(parent)))
    );
  }
  if (profile(siblings)) {
    return true;
  }
  return (
    ROOT_CACHES.includes(name) &&
    (has(siblings, 'Local State', 'file') ||
      (has(siblings, 'Default', 'dir') &&
        profile(await env.list(env.path.join(parent, 'Default')))))
  );
}

// A single matching pair must never authorise removal of unrelated files.
async function lino(env, candidate) {
  const entries = await env.list(candidate.path);
  const names = new Set(entries.map((entry) => entry.name));
  return (
    entries.length > 0 &&
    entries.every(({ name, type }) => {
      const base = name
        .replace(/\.links$/, '.lino')
        .replace(/\.lino\.sha256$/, '.lino');
      return (
        type === 'file' &&
        /^[a-f0-9]{64}\.lino$/i.test(base) &&
        names.has(base) &&
        names.has(`${base}.sha256`)
      );
    })
  );
}

async function build(env, candidate) {
  if (!has(candidate.siblings, 'package.json', 'file')) {
    return false;
  }
  let scripts;
  try {
    scripts = JSON.parse(
      await env.readText(env.path.join(candidate.parent, 'package.json'), 65536)
    )?.scripts;
  } catch {
    return false;
  }
  const entries = await env.list(candidate.path);
  const commands = Object.values(scripts ?? {});
  if (
    commands.some((cmd) => /\belectron-(builder|packager|forge)\b/.test(cmd))
  ) {
    if (await electronOutput(env, candidate.path, entries)) {
      return true;
    }
  }
  const command =
    candidate.name === 'dist'
      ? /\b(vite|astro) build\b/
      : /\breact-scripts build\b/;
  return (
    candidate.name !== 'out' &&
    commands.some((cmd) => command.test(cmd)) &&
    has(entries, 'index.html', 'file') &&
    entries.some(
      (e) => e.type === 'dir' && ['assets', 'static'].includes(e.name)
    ) &&
    entries.every((e) =>
      e.type === 'dir'
        ? ['assets', 'static'].includes(e.name)
        : e.type === 'file' &&
          /^(index\.html|favicon\.ico|asset-manifest\.json|manifest\.json|robots\.txt|vite\.svg)$/.test(
            e.name
          )
    )
  );
}

async function electronOutput(env, dir, entries) {
  const bundles = entries.filter((e) => e.type === 'dir');
  if (
    !bundles.length ||
    !entries.every(
      (e) =>
        e.type === 'dir' ||
        (e.type === 'file' &&
          /^builder-(debug|effective-config)\.ya?ml$/.test(e.name))
    )
  ) {
    return false;
  }
  for (const bundle of bundles) {
    const path = env.path.join(dir, bundle.name);
    if (bundle.name.endsWith('.app')) {
      if (!(await packagedApp(env, path))) {
        return false;
      }
      continue;
    }
    const children = await env.list(path);
    if (!children.length) {
      return false;
    }
    for (const child of children) {
      if (
        child.type !== 'dir' ||
        !child.name.endsWith('.app') ||
        !(await packagedApp(env, env.path.join(path, child.name)))
      ) {
        return false;
      }
    }
  }
  return true;
}

async function packagedApp(env, dir) {
  for (const name of ['Contents', 'Resources']) {
    if (!has(await env.list(dir), name, 'dir')) {
      return false;
    }
    dir = env.path.join(dir, name);
  }
  return has(await env.list(dir), 'app.asar', 'file');
}

async function playwrightArtifacts(env, candidate) {
  const entries = await env.list(candidate.path);
  return (
    entries.length > 0 &&
    entries.every(
      ({ name, type }) =>
        type === 'file' &&
        /^(?:console|page|network|trace|screenshot|snapshot|video)-\d{4}-\d{2}-\d{2}[\dTZ.-]*\.(?:log|yml|yaml|png|jpe?g|pdf|zip|webm|json|txt)$/i.test(
          name
        )
    )
  );
}

const browserBusy = [
  'chrome',
  'chromium',
  'electron',
  'Google Chrome',
  'msedge',
];
export const MARKED_RULES = [
  {
    id: 'playwright-artifacts',
    names: ['.playwright-cli', '.playwright-mcp'],
    description: 'Playwright CLI and MCP logs and artifacts',
    kind: 'cache',
    tier: 'moderate',
    reason: 'generated logs and captures may still be useful for debugging',
    busy: [...browserBusy, 'playwright', 'playwright-mcp', 'node'],
    validate: playwrightArtifacts,
  },
  {
    id: 'project-chromium-cache',
    names: [
      ...CACHE_LEAVES.filter((name) => !name.includes('/')),
      ...ROOT_CACHES,
    ],
    kind: 'cache',
    description: 'Chromium profile cache',
    busy: browserBusy,
    validate: chromium,
  },
  {
    id: 'project-service-worker-cache',
    names: ['CacheStorage', 'ScriptCache'],
    parentName: 'Service Worker',
    kind: 'cache',
    description: 'Chromium service worker cache',
    busy: browserBusy,
    validate: chromium,
  },
  {
    id: 'project-lino-cache',
    names: ['cache'],
    kind: 'cache',
    description: 'content-addressed Links Notation cache',
    validate: lino,
  },
  {
    id: 'js-build-output',
    names: ['out', 'dist', 'build'],
    kind: 'build',
    description: 'generated application output',
    validate: build,
  },
].map((rule) => ({
  ecosystem: 'javascript',
  busy: ['node', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'electron'],
  ...rule,
}));

export async function changedProjectMarkers(env, item) {
  if (item.ecosystem === 'rust' && item.project && cachedSource(item.project)) {
    return !(await validCachedCargo(env, item.project));
  }
  if (item.checks?.profilePaths) {
    return !(await verifiedProfile(env, item.path));
  }
  const rule = MARKED_RULES.find((entry) => entry.id === item.rule);
  if (!rule) {
    return false;
  }
  const parent = env.path.dirname(item.path);
  const candidate = {
    name: env.path.basename(item.path),
    path: item.path,
    parent,
    siblings: await env.list(parent),
  };
  return !(await rule.validate(env, candidate));
}
