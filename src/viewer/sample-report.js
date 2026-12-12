/**
 * The demo report `dss view` serves when no report path is given, so the
 * viewer has something to show before a real `dss scan --json` exists.
 */

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const rows = [
  ['bun-cache', 'safe', 2.3 * GiB, '~/.bun/install/cache'],
  ['cargo-superseded', 'safe', 1.8 * GiB, '/workspace/app/target/debug'],
  ['playwright-browsers', 'safe', 1.2 * GiB, '~/.cache/ms-playwright'],
  ['npm-cache', 'safe', 167 * MiB, '~/.npm/_cacache'],
  ['docker-build-cache', 'safe', 3.1 * GiB, 'Docker build cache'],
  ['node-modules', 'moderate', 612 * MiB, '~/old-project/node_modules'],
  ['vscode-extensions', 'moderate', 1.7 * GiB, '~/.vscode/extensions'],
  ['cargo-target', 'aggressive', 4.4 * GiB, '/workspace/app/target'],
  ['docker-stopped-container', 'moderate', 19 * MiB, 'solver-7f3a'],
];

const extras = {
  'vscode-extensions': {
    reason: 'No editor has these extensions loaded',
    requiresConfirmation: 'removeVscodeExtensions',
  },
  'docker-stopped-container': {
    blockers: ['Git repository /work/repo has 1 unpushed commit'],
  },
};

const items = rows.map(([rule, tier, bytes, path]) => ({
  id: `host:${rule}:${path}`,
  env: 'host',
  envLabel: 'host (build-01)',
  kind: 'cache',
  ecosystem: rule.split('-')[0],
  rule,
  description: path,
  path,
  paths: [path],
  bytes: Math.round(bytes),
  tier,
  reason: '',
  blockers: [],
  requiresConfirmation: null,
  ...extras[rule],
}));

export const SAMPLE_REPORT = {
  schema: 1,
  tool: 'disk-space-saviour',
  createdAt: '2026-12-12T12:00:00.000Z',
  durationMs: 4200,
  environments: [{ id: 'host', label: 'host (build-01)', depth: 0 }],
  errors: [],
  items,
};
