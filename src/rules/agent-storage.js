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
    id: 'formal-ai-cache',
    ecosystem: 'agents',
    description: 'formal-ai datasets and ephemeral caches',
    paths: ['~/.cache/formal-ai', '~/Library/Caches/formal-ai'],
    directoryOnly: true,
    mtime: true,
    busy: ['formal-ai'],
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
