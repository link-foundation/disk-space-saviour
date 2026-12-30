import { compareVersions } from './versions.js';
import { isWithin } from '../paths.js';

function attribution(id, description, path, busy, reason) {
  return {
    id,
    description,
    paths: [`~/Library/${path}`],
    busy,
    ecosystem: 'apps',
    kind: 'app-state',
    tier: 'moderate',
    reportOnly: true,
    recognizeSafe: true,
    mtime: true,
    reason: `Report only. ${reason}`,
  };
}

export const MAC_STORAGE_RULES = [
  {
    ...attribution(
      'vscode-agent-sdk',
      'VS Code agent SDK',
      'Application Support/Code/agent-host/sdk-cache/*/*',
      ['Code', 'Code Helper', 'code'],
      'A newer version alone cannot disprove session, extension or offline pins.'
    ),
    directoryOnly: true,
  },
  attribution(
    'notion-pending-update',
    'Notion pending update and metadata',
    'Application Support/Caches/notion-updater/pending',
    ['Notion', 'ShipIt', 'notion-updater'],
    'Keep pending files together. Installed version and updater supersession are unverified.'
  ),
  attribution(
    'tree-sitter-language-pack',
    'Tree-sitter language pack',
    'Caches/tree-sitter-language-pack/*/*',
    ['tree-sitter', 'ts-pack'],
    'Keep offline parsers, loaded libraries, locks and downloads together.'
  ),
  attribution(
    'music-artwork',
    'Apple Music artwork only',
    'Caches/com.apple.Music/MusicUIArtworkCache',
    ['Music', 'musicd'],
    'Artwork regeneration unverified. SubscriptionPlayCache, library and offline media are separate.'
  ),
];

export function protectedMacStorage(path) {
  return /\/Library\/(?:Application Support\/(?:Code\/agent-host|Caches\/notion-updater)|Caches\/(?:tree-sitter-language-pack|com\.apple\.Music))(?:\/|$)/i.test(
    path
  );
}

async function sdkStatus(env, target) {
  const provider = env.path.dirname(target);
  const version = env.path.basename(target);
  const siblings = await env.list(provider);
  for (const entry of siblings) {
    if (
      entry.type === 'symlink' &&
      (await env.realPath(entry.path)) === target
    ) {
      return 'referenced';
    }
    if (
      /^(?:current|pinned|active)(?:\.txt)?$/i.test(entry.name) &&
      entry.type === 'file' &&
      (await env.readText(entry.path, 256))?.trim() === version
    ) {
      return 'pinned';
    }
  }
  const numeric = /^v?\d+(?:\.\d+)+$/;
  const versions = siblings.filter(
    (e) => e.type === 'dir' && numeric.test(e.name)
  );
  if (!numeric.test(version)) {
    return 'unknown version';
  }
  if (versions.some((e) => compareVersions(e.name, version) > 0)) {
    return 'older, pins unverified';
  }
  return versions.length === 1 ? 'sole version' : 'latest observed';
}

export async function macDescription(env, rule, target) {
  if (rule.id === 'vscode-agent-sdk') {
    return `${rule.description} (${await sdkStatus(env, target)})`;
  }
  if (rule.id === 'tree-sitter-language-pack') {
    const name = env.path.basename(target);
    if (/lock/i.test(name)) {
      return 'Tree-sitter parser lock';
    }
    return /bundle|archive|\.tar|\.zip/i.test(name)
      ? 'Tree-sitter parser bundle'
      : /lib|parser|\.so|\.dylib/i.test(name)
        ? 'Tree-sitter runtime library'
        : rule.description;
  }
  return rule.description;
}

export async function withinLibrary(env, home, target) {
  const [root, path] = await Promise.all([
    env.realPath(home),
    env.realPath(target),
  ]);
  return (
    root &&
    path &&
    isWithin(path, root, env.path) &&
    env.path.relative(root, path) === env.path.relative(home, target)
  );
}
