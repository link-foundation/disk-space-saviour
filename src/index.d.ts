/**
 * Type declarations for disk-space-saviour.
 */

export type Tier = 'safe' | 'moderate' | 'aggressive';
export type Size = number | string;
export type Duration = number | string;

export interface ScanOptions {
  /** Search mounted local drives for host projects. */
  allDrives?: boolean;
  /** Directories to search for projects (default: homes and tmp dirs). */
  roots?: string[] | string | null;
  /**
   * Project roots inside every scanned container (all Docker depths).
   * Replaces the container defaults; without it containers search their
   * homes, temporary directories, common workspace paths and every `roots`
   * path that exists inside them.
   */
  containerRoots?: string[] | string | null;
  /** Directory depth for project search. */
  maxDepth?: number;
  /** Search temporary workspaces with project rules only. */
  tempProjects?: boolean;
  /** Time budget per filesystem environment (`10m`; the `dss emergency` command uses `2m`); incomplete findings are kept. */
  scanBudget?: Duration;
  /** Persistent scan/index directory. Library default is false; CLI uses XDG state. */
  cacheDir?: string | false;
  /** Use verified Spotlight/locate hints before the discovery walk. */
  platformIndex?: boolean;
  /** Background worker pool size; default is the physical core count, `1` is serial. */
  jobs?: number | null;
  signal?: AbortSignal;
  safeOnly?: boolean;
  recheckProgressMs?: number;
  onRecheckProgress?: (progress: {
    checked: number;
    total: number;
    elapsedMs: number;
  }) => void;
  onScanProgress?: (progress: {
    env: string;
    scanner: string;
    rule?: string;
    phase?: string;
    remaining?: number;
    elapsedMs: number;
    items: number;
    candidates: number;
    filesSized: number;
    directoriesSized: number;
    indexHits: number;
    sizeCacheHits: number;
    status: string;
  }) => void;
  /** Activity window: newer files are kept (`1h`). */
  staleAge?: Duration;
  /** Alias of `staleAge`. */
  olderThan?: Duration;
  /** Idle time before agent scratch and similar leftovers count as abandoned (`30d`). Project build and dependency directories do not depend on it. */
  inactive?: Duration;
  /** Items smaller than this are dropped (`1M`). */
  minSize?: Size;
  /** Scan the host file system (`false` for Docker only). */
  host?: boolean;
  /** `true` requires Docker, `false` skips it, `null` uses it if reachable. */
  docker?: boolean | null;
  /** Docker nesting depth (1 = containers of the host daemon). */
  dockerDepth?: number;
  /** Container ids, names or unique prefixes to limit Docker work to. */
  containers?: string[] | string;
  scanners?: Array<'projects' | 'global' | 'versions' | 'agents' | 'system'>;
  /** Only these ecosystems, rules or kinds. */
  only?: string[] | string;
  /** Paths or basename globs never touched. */
  exclude?: string[] | string;
  includeVolumes?: boolean;
  removeStoppedContainers?: boolean;
  /** Opt-in age after which failed containers may pass the investigation hold. */
  investigationMaxAge?: Duration | null;
  /**
   * Stopped containers (name, id or id prefix of 12+ characters) the
   * operator approves one by one, including ones kept for investigation.
   */
  removeContainers?: string[] | string;
  /**
   * Unused tagged images (`repo:tag`, `repo` for `:latest`, or an id prefix
   * of 12+ characters) the operator approves one by one. No tier removes
   * an image without it or an interactive yes.
   */
  removeImages?: string[] | string;
  /**
   * VS Code extensions no installed editor uses; the check runs again
   * before deletion. No tier removes them without it or an interactive yes.
   */
  removeVscodeExtensions?: boolean;
  /** VS Code settings and workspace state no installed editor uses. */
  removeVscodeUserData?: boolean;
  /** JetBrains IDE builds installed by Toolbox. */
  removeJetbrainsToolboxApps?: boolean;
  /** Steam client data and launcher links; games and saves are lost. */
  removeSteamData?: boolean;
  /** Python packages installed globally with pip. */
  removePythonPackages?: boolean;
  /** The whole Pixi installation (~/.pixi): binary, environments, manifests. */
  removePixi?: boolean;
  removeRunLogs?: boolean;
  /**
   * The whole Homebrew prefix with its installed formulas; run the official
   * uninstall script first when possible.
   */
  removeHomebrew?: boolean;
  /**
   * Remove pixi/brew PATH and shellenv lines from shell config files when a
   * manager installation is removed, writing a backup of each file first.
   */
  cleanShellConfig?: boolean;
  allowDirtyRepos?: boolean;
  /** Exact container ids whose verified Git changes may be removed. */
  allowDirtyContainers?: string[] | string;
  /**
   * Do not block items for processes whose open files cannot be inspected
   * (for example root daemons when dss runs as a normal user). Ownership,
   * arguments and daemon storage still scope the uncertainty.
   * Report filesystem EACCES and EPERM skips as nonfatal notes.
   */
  ignoreUnreadable?: boolean;
  /** Delete files directly, never through native cache commands. */
  noNative?: boolean;
  /** journald size to keep (`512M`). */
  journalKeep?: Size;
  backupDir?: string | null;
  auditDir?: string | null;
}

export interface CleanOptions extends ScanOptions {
  tier?: Tier;
  dryRun?: boolean;
  /** Interactive confirmation for items that need it. */
  confirm?: (item: Item) => boolean | Promise<boolean>;
  /** `false` skips writing the audit log file. */
  audit?: boolean;
  onEntry?: (entry: AuditEntry, item: Item) => void;
}

export interface EmergencyOptions extends CleanOptions {
  /** Available bytes wanted, e.g. `20G`. */
  free?: Size;
  /** Maximum used percentage, e.g. `80%`. */
  until?: number | string;
  /** Volume to watch (default `/`). */
  path?: string;
  /** Reuse an existing scan. */
  report?: Report;
}

export interface Action {
  type: 'remove' | 'command' | 'docker-rm' | 'none';
  paths?: string[];
  argv?: string[];
  containerId?: string;
  name?: string;
  [key: string]: unknown;
}

export interface Item {
  id: string;
  env: string;
  envLabel: string;
  kind: string;
  ecosystem: string;
  rule: string;
  description: string;
  path: string | null;
  paths: string[];
  discoveryDepth?: number;
  occupiedBytes?: number;
  kept?: { path: string; reason: string }[];
  cacheBytes?: number;
  /**
   * Physically reclaimable bytes: blocks of hard-linked files with a link
   * outside the item are not counted.
   */
  bytes: number;
  /** Blocks reachable from the item (each inode once); set with sharedBytes. */
  allocatedBytes?: number;
  /** Blocks retained by hard links outside the item; present when non-zero. */
  sharedBytes?: number;
  /** Cached size is advisory; cleanup always measures again. */
  sizeEstimated?: boolean;
  /** Merged filesystem bytes, including image data, when measured in Docker. */
  totalBytes?: number;
  /** Immutable image bytes excluded from reclaimable totals. */
  imageBytes?: number;
  activity?: { evidence: string | null; visibility: string };
  provenBytes?: number;
  writableDescendants?: Array<{ path: string; bytes: number }>;
  /** The object was discovered but its reclaimable size could not be measured. */
  sizeUnknown?: boolean;
  totalSizeUnknown?: boolean;
  layerReason?: string;
  scanner?: string;
  newestMtimeMs: number;
  tier: Tier;
  reason: string;
  blockers: string[];
  requiresConfirmation: string | null;
  parentId: string | null;
  action: Action;
  /** Unused tagged images (`docker-unused-image`). */
  image?: {
    ref: string;
    id: string;
    bytes: number;
    createdAt: string | null;
    /** Last removed container that ran this image, when dss backed it up. */
    lastUsedBy: {
      container: string;
      session: string | null;
      taskUrl: string | null;
      finishedAt: string | null;
    } | null;
  };
  [key: string]: unknown;
}

export interface Disk {
  total?: number;
  free: number;
  used: number;
  path?: string;
}

export interface EnvironmentDescriptor {
  id: string;
  label: string;
  kind: 'host' | 'container';
  depth: number;
  chain: Array<{
    containerId: string;
    name: string;
    daemonId?: string;
    startedAt?: string;
    desktop?: boolean;
  }>;
  hint?: string | null;
  unreadableProcesses?: {
    count: number;
    category: 'permission-denied';
    ignored: boolean;
  };
  disk?: Disk | null;
  swap?: {
    platform?: 'darwin' | 'linux';
    total: number;
    used: number;
    free: number;
    holders: Array<{
      pid: number;
      command: string;
      /** Resident plus compressed and swapped memory. */
      memoryBytes: number;
      /** macOS only. */
      compressedBytes?: number;
      /** Linux only (`VmSwap`). */
      swappedBytes?: number;
      /** Change since the earliest scan of the last week listing this process. */
      growth?: { since: number; memoryBytes: number };
      /** The dss process itself, never named as one to quit. */
      self?: boolean;
    }>;
    /** Change since the earliest scan of the last week. */
    growth?: { since: number; usedBytes: number } | null;
    /** Large, growing, or disk-threatening swap, naming the memory holders. */
    warnings?: string[];
    attribution: string;
    advice: string;
  } | null;
  scanStatus?:
    | 'scanning'
    | 'complete'
    | 'goal-reached'
    | 'aborted'
    | 'budget-exceeded'
    | 'error'
    | null;
  /** What `scanStatus: complete` covers in this environment. */
  scope?: ScanScope | null;
  layerSource?: string | null;
  layerReason?: string | null;
  notes?: string[];
  /** Background worker pool size used for this environment. */
  jobs?: number | null;
}

export interface ScanScope {
  belowThreshold?: Record<string, { count: number; bytes: number }>;
  savedSelection?: boolean;
  systemAccess?: 'root' | 'non-root';
  recognized?: Array<{ path: string; rule: string }>;
  access?: {
    skippedPrivate: number;
    rules: string[];
    ignored: Array<{ code: string; category: string }>;
  };
  roots: Array<{
    path: string;
    source: 'roots' | 'container-roots' | 'home' | 'tmp' | 'container-default';
    status:
      | 'searched'
      | 'partial'
      | 'absent'
      | 'inaccessible'
      | 'pruned'
      | 'excluded'
      | 'not-searched'
      | 'pending';
  }>;
  maxDepth: number;
  exclude: string[];
  /** Mount points never traversed (unselected, read-only or overlay). */
  prunedMounts: string[];
  note: string;
}

export interface TierTotal {
  items: number;
  bytes: number;
  /** Visible blocked bytes, including data whose writable size is unknown. */
  totalBytes?: number;
  unknownBytes?: number;
  other?: { items: number; bytes: number; itemIds: string[] };
}

export interface Coverage {
  partial: boolean;
  byCode: Record<string, number>;
  byCategory: Record<string, number>;
  rules: string[];
  skippedPrivate: number;
  skippedContainers: number;
  unmeasured: number;
  limited: Array<{ env: string; reasons: string[] }>;
  retry: string[];
}

export interface Drive {
  auxiliary?: boolean;
  projectStatus?: string;
  fixedLocations?: number;
  path: string;
  source: string;
  readonly: boolean;
  status: string;
  disk: Disk | null;
  error?: string;
}

export interface RuleSummary {
  rule: string;
  selected: number;
  selectedBytes: number;
  filtered: number;
  filteredBytes: number;
  blocked: number;
  blockedBytes: number;
  unknown: number;
  unknownBytes: number;
  consentBytes: number;
  verifiedBytes: number;
  next: string;
}

export interface Report {
  ruleSummary?: RuleSummary[];
  coverage?: Coverage;
  drives?: Array<Drive & { totals: Report['totals'] }>;
  driveWarnings?: string[];
  schema: number;
  tool: 'disk-space-saviour';
  createdAt: string;
  durationMs: number;
  aborted?: boolean;
  authentication?: { hostname: string; uid: number | string; digest: string };
  audit?: { file: string | null; error: string; code?: string };
  host: { env: string; label: string; platform: string };
  options: Record<string, unknown>;
  environments: EnvironmentDescriptor[];
  items: Item[];
  /** What the scan kept or could not inspect, in plain sentences. */
  notes?: string[];
  /**
   * Known APFS app clones, excluded because exclusive allocation is unverified.
   * Executable inode identity does not establish full-bundle block sharing.
   */
  shared?: Array<{
    rule: string;
    path: string;
    apparentBytes: number;
    sharedWith: string | null;
    sharingUncertain?: boolean;
  }>;
  /** Tier totals exclude items that need explicit consent (`consent`). */
  totals: Record<Tier | 'blocked' | 'consent', TierTotal>;
  docker: {
    daemons: Array<Record<string, unknown>>;
    containers: Array<
      Record<string, unknown> & {
        daemonProbe?: { status: string; id?: string; matchedEnv?: string };
        skipReason?: string;
      }
    >;
    skipped?: number;
    hints: Array<Record<string, unknown>>;
    volumes: Array<Record<string, unknown>>;
  } | null;
  errors: Array<{
    env: string;
    scanner: string;
    message: string;
    category?: string;
    rules?: string[];
    rule?: string;
    phase?: string;
    remaining?: number;
    path?: string;
    code?: 'EACCES' | 'EPERM';
  }>;
}

export interface AuditEntry {
  id: string;
  env: string;
  envLabel: string;
  rule: string;
  tier: Tier;
  kind: string;
  description: string;
  path: string | null;
  paths: string[];
  pathCount: number;
  deletedPaths: string[];
  skippedPaths: { path: string; reason: string }[];
  status: 'planned' | 'removed' | 'skipped' | 'failed';
  reason: string | null;
  plannedBytes: number;
  /** Direct removal paths that passed the preview checks, with per-path allocation. Shared blocks may be counted in more than one path. */
  plannedPaths?: Array<{ path: string; allocatedBytes: number | null }>;
  freedBytes: number;
  /** True when authoritative before/after allocation could not be measured. */
  freedEstimated?: boolean;
  /**
   * `'hardlink-aware-measurement'`: before/after writable-layer measurement
   * that excludes blocks retained by hard links outside the deletion set;
   * `'hardlink-aware-estimate'`: the link-aware selection estimate;
   * `'path-delta'`: a bare per-path size delta, not proof of reclamation.
   */
  freedAccounting?:
    | 'hardlink-aware-measurement'
    | 'hardlink-aware-estimate'
    | 'path-delta';
  /** Blocks of deleted files that stay allocated through outside hard links. */
  sharedBytes?: number;
  durationMs: number;
  backup?: string;
  [key: string]: unknown;
}

export interface EnvironmentTotal {
  label: string;
  freedBytes: number;
  plannedBytes: number;
  freedEstimated?: boolean;
  leftBytes: number;
  removed: number;
  planned: number;
  skipped: number;
  failed: number;
}

export interface AuditLog {
  sourceCoverage?: Coverage;
  notes?: string[];
  ruleSummary?: RuleSummary[];
  skippedSelections?: Array<{
    id: string;
    rule: string;
    reasons: string[];
    bytes: number;
    next: string;
  }>;
  activityWindowMs?: number;
  coverage?: Coverage;
  schema: number;
  tool: 'disk-space-saviour';
  command: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string | null;
  aborted?: boolean;
  report?: Partial<Report>;
  error?: string;
  entries: AuditEntry[];
  freedBytes: number;
  /** True when any credited entry is estimated (also when mixed with measurements). */
  freedEstimated?: boolean;
  /** Observations per environment/device; never sum across containers. */
  filesystems?: FilesystemObservation[];
  /** Single host filesystem only; signed available-space change, not attribution. */
  freeBytesDelta?: number;
  plannedBytes: number;
  environments: Record<string, EnvironmentTotal>;
  file?: string;
  /** Set while the disk was too full to write the log; deletion went on. */
  auditError?: { message: string; code: string };
  goal?: { freeBytes: number | null; untilPercent: number | null };
  goalMet?: boolean;
  reachedTier?: Tier;
  diskBefore?: Disk;
  diskAfter?: Disk;
  [key: string]: unknown;
}

export interface FilesystemObservation {
  env: string;
  label: string;
  path: string;
  device: number | string | null;
  diskBefore: Disk;
  diskAfter?: Disk;
  freeBytesDelta?: number;
  entryIds: string[];
  /** Omitted when an item spans multiple observed filesystems. */
  attributedBytes?: number;
  freedEstimated?: boolean;
  materialDifference?: boolean;
}

export declare const TIERS: Tier[];

/** Finds reclaimable space. Never deletes. */
export declare function scan(options?: ScanOptions): Promise<Report>;

/** Deletes what `options.tier` allows, re-checking every item first. */
export declare function clean(
  report: Report,
  options?: CleanOptions
): Promise<AuditLog>;

/** Escalates tiers until the free-space goal is met, then stops. */
export declare function emergency(options: EmergencyOptions): Promise<AuditLog>;

export interface UsageOptions {
  baseline?: string;
  /** Walk each mounted local drive separately. */
  allDrives?: boolean;
  /** Directories to walk; default the macOS Data volume or `/`. */
  roots?: string[] | null;
  /** Smallest directory in the tree, in bytes; default 1% of a root. */
  minSize?: number;
  verbose?: boolean;
  signal?: AbortSignal;
  auditDir?: string;
  /** Background worker pool size; default is the physical core count. */
  jobs?: number;
  onUsageProgress?: (progress: {
    root: string;
    elapsedMs: number;
    entries: number;
    at: string | null;
  }) => void;
}

export interface UsageReport {
  drives: Array<
    Drive & {
      known?: { freeable: number; blocked: number; shared: number };
    }
  >;
  driveWarnings: string[];
  schema: 1;
  createdAt: string;
  durationMs: number;
  platform: string;
  jobs: number;
  scan: {
    file: string;
    createdAt: string | null;
    ageMs: number | null;
    filters: Record<string, unknown>;
    scope: Partial<ScanScope>;
    status: string | null;
    coverage: Coverage;
    errors: Report['errors'];
    limitations: string[];
  } | null;
  roots: Array<{
    root: string;
    path: string;
    bytes: number;
    entries: number;
    tree: object;
    files: Array<{ path: string; bytes: number }>;
    [key: string]: unknown;
  }>;
  volumes: Array<{
    name: string;
    mount: string | null;
    bytes: number;
    role: string;
  }>;
  snapshots: number | null;
}

/** Shows where the space of whole volumes goes. Never deletes. */
export declare function usage(options?: UsageOptions): Promise<UsageReport>;
export declare function formatUsage(report: UsageReport): string;

export declare function formatReport(
  report: Report,
  options?: { verbose?: boolean }
): string;
export declare function formatAudit(
  audit: AuditLog,
  options?: { verbose?: boolean }
): string;

/** Runs the `dss` command line and resolves to its exit code. */
export declare function runCli(
  argv: string[],
  deps?: { io?: object; api?: object }
): Promise<number>;

export declare function parseSize(value: string | number): number;
export declare function parseDuration(value: string | number): number;
export declare function parsePercent(value: string | number): number;
export declare function formatBytes(bytes: number): string;
export declare function formatDuration(ms: number): string;
export declare function goalMet(
  goal: { freeBytes: number | null; untilPercent: number | null },
  disk: Disk
): boolean;
export declare function selectByTier(items: Item[], tier: Tier): Item[];
export declare function dropNested(items: Item[]): Item[];
