import { protectedMacStorage } from './mac-storage.js';
/** Persistent state is visible in scan and usage reports at every age. */
function state(id, description, paths, ecosystem = 'agents') {
  return {
    id,
    ecosystem,
    description,
    paths,
    kind: 'app-state',
    tier: 'moderate',
    reportOnly: true,
    reason: 'persistent application state (report only)',
  };
}

export const AGENT_STORAGE_RULES = [
  state('codex-sessions', 'Codex sessions', ['~/.codex/sessions']),
  state('hive-mind-sqlite', 'Hive Mind SQLite data and forks', [
    '~/.codex/.hive-mind-sqlite',
    '~/.codex/.hive-mind-sqlite-forks',
  ]),
  state('opencode-state', 'OpenCode database, output, logs and snapshots', [
    '~/.local/share/opencode/opencode.db',
    '~/.local/share/opencode/tool-output',
    '~/.local/share/opencode/log',
    '~/.local/share/opencode/snapshot',
  ]),
  {
    id: 'package-registry-manager-browser-caches',
    ecosystem: 'apps',
    description: 'Package Registry Manager Chromium HTTP and code caches',
    paths: ['Default', 'Profile *'].flatMap((profile) =>
      ['Cache', 'Code Cache'].map(
        (leaf) =>
          `~/Library/Caches/package-registry-manager/browser-profile*/${profile}/${leaf}`
      )
    ),
  },
  state(
    'package-registry-manager-state',
    'Package Registry Manager profile and cache',
    [
      '~/Library/Application Support/package-registry-manager',
      '~/Library/Caches/package-registry-manager',
    ],
    'apps'
  ),
  state(
    'gitkraken-cli-state',
    'GitKraken CLI data',
    ['~/Library/Application Support/GitKrakenCLI'],
    'apps'
  ),
  {
    ...state('formal-ai-cache', 'formal-ai storage', [
      '~/.cache/formal-ai/*',
      '~/Library/Caches/formal-ai/*',
      '{XDG_CACHE_HOME}/formal-ai/*',
      '{FORMAL_AI_CACHE_DIR}/*',
    ]),

    mtime: true,
    reason:
      'Report only. Dataset provenance and exclusive ownership are unverified. Agent homes can contain credentials, transcripts, logs and daemon state.',
  },
  {
    ...state(
      'codex-thread-history',
      'Codex thread history and SQLite sidecars',
      ['~/.codex/thread_history*.sqlite*']
    ),
    busy: ['codex'],
    mtime: true,
    reason:
      'Report only. Live or offline conversation history and transaction files must stay together.',
  },
  {
    ...state(
      'meta-sovereign-store',
      'Meta Sovereign primary state, media and logs',
      ['~/Library/Application Support/Meta Sovereign/store/*'],
      'apps'
    ),
    excludeNames: ['runtime'],
    busy: ['Meta Sovereign'],
    mtime: true,
    reason:
      'Report only. Requires application verification or manual review. A PID in a snapshot name cannot establish abandonment.',
  },
  {
    ...state(
      'qoder-shared-index',
      'Qoder shared client index',
      ['~/Library/Application Support/Qoder/SharedClientCache/index/*'],
      'apps'
    ),
    busy: ['Qoder'],
    mtime: true,
    reason:
      'Report only. Rebuildability of this index and version has not been established.',
  },
  {
    ...state(
      'qoder-shared-cache',
      'Qoder shared client cache',
      ['~/Library/Application Support/Qoder/SharedClientCache/cache'],
      'apps'
    ),
    busy: ['Qoder'],
    mtime: true,
    reason:
      'Report only. Shared client cache contents and recovery are unverified.',
  },
  {
    ...state(
      'zoom-cef-components',
      'Zoom CEF component archive cache',
      ['~/Library/Caches/us.zoom.xos/ZoomCefWebView/component_crx_cache'],
      'apps'
    ),
    busy: ['zoom', 'zoom.us', 'ZoomCefWebView'],
    mtime: true,
    reason:
      'Report only. Component availability for this installed version is unverified.',
  },
  {
    ...state(
      'corepack-store',
      'Corepack package manager store',
      ['~/.cache/node/corepack/v1', '{COREPACK_HOME}/v1'],
      'node'
    ),
    busy: ['corepack', 'pnpm', 'yarn', 'node'],
    mtime: true,
    reason:
      'Report only. Offline pins, shared links and package manager references cannot be ruled out.',
  },
  {
    id: 'archive-public-sessions-cache',
    ecosystem: 'agents',
    description: 'archive-public-sessions cached repositories and dry runs',
    paths: ['~/.cache/archive-public-sessions'],
    directoryOnly: true,
    tier: 'moderate',
    minAge: 'stale',
    git: 'ifPresent',
    busy: ['archive-public-sessions', 'git'],
  },
  {
    id: 'x-ai-router-build',
    ecosystem: 'agents',
    description: 'x-ai-router cached source and build output',
    paths: ['~/.cache/x-ai-router/src'],
    directoryOnly: true,
    tier: 'moderate',
    minAge: 'stale',
    git: 'ifPresent',
    busy: ['x-ai-router', 'cargo', 'rustc', 'git'],
  },
  {
    id: 'codex-primary-runtime',
    ecosystem: 'agents',
    description: 'downloaded Codex primary runtime',
    paths: ['~/.cache/codex-runtimes/codex-primary-runtime'],
    directoryOnly: true,
    tier: 'moderate',
    mtime: true,
    busy: ['codex'],
  },
  {
    id: 'opencode-workdirs',
    scope: 'tmp',
    ecosystem: 'tmp',
    description: 'stale OpenCode temporary working directories',
    paths: ['{TMP}/opencode/*'],
    directoryOnly: true,
    tier: 'moderate',
    minAge: 'stale',
    git: 'ifPresent',
    busy: ['opencode', 'git', 'node', 'bun'],
  },
  {
    id: 'localsr-cache',
    ecosystem: 'apps',
    description: 'LocalSR application cache',
    paths: ['~/Library/Caches/LocalSR'],
    directoryOnly: true,
    mtime: true,
    busy: ['LocalSR'],
  },
  {
    id: 'localsr-models',
    ecosystem: 'apps',
    description: 'downloaded LocalSR models',
    paths: ['~/Library/Application Support/LocalSR/models'],
    directoryOnly: true,
    tier: 'moderate',
    mtime: true,
    busy: ['LocalSR'],
  },
  {
    id: 'macos-metal-cache',
    ecosystem: 'system',
    tmpBasename: 'T',
    scope: 'tmp',
    description: 'per-application Metal GPU cache',
    paths: ['{TMP}/../C/*/com.apple.metal'],
    directoryOnly: true,
    minAge: 'stale',
  },
  {
    id: 'macos-wallpaper-cache',
    ecosystem: 'system',
    tmpBasename: 'T',
    scope: 'tmp',
    description: 'macOS wallpaper cache',
    paths: [
      '{TMP}/../C/com.apple.wallpaper.caches',
      '{TMP}/../C/*/com.apple.wallpaper.caches',
    ],
    directoryOnly: true,
    minAge: 'stale',
    busy: ['WallpaperAgent'],
  },
];

// Also protect legacy reports and overlapping project rules (for instance
// a node_modules directory inside an offline agent home).
export function protectedStorage(item) {
  if (item.rule === 'formal-ai-cache') {
    return 'formal-ai storage requires manual review';
  }
  return item.paths?.some((target) => protectedPath(target))
    ? 'protected application or package manager state'
    : null;
}

function protectedPath(target) {
  const path = target.replaceAll('\\', '/');
  return (
    protectedMacStorage(path) ||
    /\/(?:\.cache|Library\/Caches)\/formal-ai(?:\/|$)/i.test(path) ||
    /\/(?:\.hive-native|\.bun\/hive-mind-cli-versions|node\/corepack|Qoder\/SharedClientCache|ZoomCefWebView\/component_crx_cache)(?:\/|$)/i.test(
      path
    ) ||
    /\/\.codex\/thread_history[^/]*\.sqlite/i.test(path) ||
    /\/Meta Sovereign\/store(?:$|\/(?!runtime\/releases\/))/i.test(path)
  );
}

export function storageRule(env, rule, base, target) {
  const name = env.path.basename(target);
  if (rule.id === 'formal-ai-cache') {
    let description = 'formal-ai unknown artifact';
    if (name === 'ephemeral') {
      description = 'formal-ai isolated agent homes and history';
    }
    if (
      /^(wikidata|wiktionary(?:-ru|-render|-reverse|-pivot)?|rnc-frequency|ruwiki-context|ruwiki-frequency|http|tatoeba)$/.test(
        name
      )
    ) {
      description = `formal-ai dataset ${name}`;
    }
    return {
      ...rule,
      description,
      reason:
        rule.reason +
        ' Verify the writer and schema, exclusive ownership, last use, locks and a reachable source or offline copy before regeneration. Inspect with clean --force --only formal-ai-cache --dry-run.',
    };
  }
  if (rule.id === 'meta-sovereign-store' && name.startsWith('.snapshot-db-')) {
    return { ...rule, description: 'Meta Sovereign database snapshot' };
  }
  if (
    rule.id === 'bun-cache' &&
    (target !== env.path.join(base.home, '.bun/install/cache') ||
      (env.vars.BUN_INSTALL &&
        env.path.normalize(env.vars.BUN_INSTALL) !==
          env.path.join(base.home, '.bun')))
  ) {
    return {
      ...rule,
      reportOnly: true,
      tier: 'moderate',
      mtime: true,
      description: 'Alternate Bun install cache',
      reason:
        'Report only. Cannot verify installed references, hard links or offline pins for a different Bun root.',
    };
  }
  return rule;
}
