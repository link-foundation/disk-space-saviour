/**
 * apt registry diagnosis and repair (#79): consent-based uninstall and
 * cleanup depend on a working package registry. This module reads the apt
 * configuration without changing anything, reports missing, disabled or
 * orphaned sources and the packages that depend on them, and plans a
 * repair: official Ubuntu sources are regenerated for the detected release
 * and architecture, third-party lists are restored only from verified
 * vendor definitions or an explicit backup directory, every overwritten or
 * removed file is backed up first, and `apt-get update` verifies the
 * result. Repair needs root and explicit consent; diagnosis never writes.
 */

import { promises as fsp } from 'node:fs';

import { backupDirectory, recordAudit, startAudit } from './audit.js';
import { LocalEnv } from './env/local.js';

/**
 * apt configuration lives at POSIX paths (`/etc/apt`), so this module joins
 * and splits them with POSIX semantics on every host. The platform `path`
 * module would emit `\etc\apt` on Windows, which is wrong for apt and makes
 * the diagnosis platform-dependent.
 */
function joinPath(...parts) {
  return parts
    .filter((part) => part !== '' && part !== undefined && part !== null)
    .join('/')
    .replace(/\/{2,}/g, '/');
}

function baseName(target) {
  const index = target.lastIndexOf('/');
  return index === -1 ? target : target.slice(index + 1);
}

function dirName(target) {
  const index = target.lastIndexOf('/');
  return index <= 0 ? '/' : target.slice(0, index);
}

/** Suffixes apt, dpkg and editors leave on disabled or saved source lists. */
export const INACTIVE_SUFFIXES = [
  '.save',
  '.disabled',
  '.bak',
  '.dpkg-dist',
  '.dpkg-old',
  '.removed',
  '.swp',
  '~',
];

/** Home directories where a user may have moved their source lists. */
export const BACKUP_DIR_NAMES = [
  'apt-sources-backup',
  'apt-backup',
  'apt-backups',
];

/**
 * Verified third-party source definitions: official URLs and keyring paths
 * only. `$CODENAME` and `$ARCH` are substituted from the detected system.
 * A list is restored from here when its vendor packages are installed or
 * the user names the vendor explicitly.
 */
export const VENDOR_SOURCES = [
  {
    vendor: 'docker',
    file: 'docker.list',
    packages: [
      'docker-ce',
      'docker-ce-cli',
      'containerd.io',
      'docker-buildx-plugin',
      'docker-compose-plugin',
    ],
    keyring: '/etc/apt/keyrings/docker.asc',
    lines: [
      'deb [arch=$ARCH signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $CODENAME stable',
    ],
  },
  {
    vendor: 'google-chrome',
    file: 'google-chrome.list',
    packages: [
      'google-chrome',
      'google-chrome-stable',
      'google-chrome-beta',
      'google-chrome-unstable',
    ],
    keyring: '/usr/share/keyrings/google-chrome.gpg',
    lines: [
      'deb [arch=$ARCH signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main',
    ],
  },
  {
    vendor: 'vscode',
    file: 'vscode.list',
    packages: ['code', 'code-insiders'],
    keyring: '/usr/share/keyrings/packages.microsoft.gpg',
    lines: [
      'deb [arch=$ARCH signed-by=/usr/share/keyrings/packages.microsoft.gpg] https://packages.microsoft.com/repos/code stable main',
    ],
  },
  {
    vendor: 'steam',
    file: 'steam.list',
    packages: ['steam-launcher', 'steam'],
    keyring: '/usr/share/keyrings/steam.gpg',
    lines: [
      'deb [arch=$ARCH signed-by=/usr/share/keyrings/steam.gpg] https://repo.steampowered.com/steam/ stable steam',
    ],
  },
  {
    vendor: 'pgdg',
    file: 'pgdg.list',
    packages: ['postgresql', 'postgresql-client'],
    keyring: '/usr/share/keyrings/pgdg.gpg',
    lines: [
      'deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt $CODENAME-pgdg main',
    ],
  },
];

/** Official Ubuntu mirrors, tried in order when choosing a reachable one. */
export const UBUNTU_MIRRORS = [
  'http://archive.ubuntu.com/ubuntu',
  'http://security.ubuntu.com/ubuntu',
];

/** A real `deb`/`deb-src` source line: URI and suite are required. */
const SOURCE_LINE = /^(deb|deb-src)\s+(?:\[[^\]]*\]\s+)?\S+\s+\S+/;

/** One `deb`/`deb-src` line: its URI and suite. */
const DEB_ENTRY = /^deb(?:-src)?\s+(?:\[[^\]]*\]\s+)?(\S+)\s+(\S+)/;

/** A `signed-by=PATH` keyring reference inside a source line. */
const SIGNED_BY = /signed-by=([^\]\s]+)/g;

/**
 * Parses `/etc/os-release` content into the fields repair needs.
 * @param {string} text
 */
export function parseOsRelease(text) {
  const fields = {};
  for (const line of text.split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) {
      fields[match[1]] = match[2].replace(/^"(.*)"$/, '$1');
    }
  }
  return {
    id: fields.ID ?? '',
    codename: fields.VERSION_CODENAME ?? '',
    versionId: fields.VERSION_ID ?? '',
  };
}

/** Maps a `uname -m` machine to a dpkg architecture. */
export function mapArch(machine) {
  const map = {
    x86_64: 'amd64',
    aarch64: 'arm64',
    armv7l: 'armhf',
    i386: 'i386',
    i686: 'i386',
  };
  return map[machine] ?? machine;
}

/**
 * Detects the distribution and architecture. Reads `/etc/os-release` and
 * asks `dpkg --print-architecture`, falling back to `uname -m`.
 * @param {object} env environment adapter
 * @param {object} [options] `{osRelease}` overrides the os-release path
 */
export async function detectSystem(env, options = {}) {
  const osReleasePath = options.osRelease ?? '/etc/os-release';
  const text = await env.readText(osReleasePath);
  const os = text
    ? parseOsRelease(text)
    : { id: '', codename: '', versionId: '' };
  const arch = await detectArch(env);
  return {
    ...os,
    arch,
    supported: os.id === 'ubuntu' || os.id === 'debian',
  };
}

async function detectArch(env) {
  try {
    const result = await env.run(['dpkg', '--print-architecture']);
    if (result.code === 0 && result.stdout.trim()) {
      return result.stdout.trim();
    }
  } catch {
    // dpkg absent: fall back to uname
  }
  try {
    const result = await env.run(['uname', '-m']);
    return result.code === 0 ? mapArch(result.stdout.trim()) : '';
  } catch {
    return '';
  }
}

/** Whether a source file name is an inactive (saved/disabled) list. */
export function inactiveStatus(name) {
  return INACTIVE_SUFFIXES.find((suffix) => name.endsWith(suffix)) ?? null;
}

/** Counts real `deb`/`deb-src` lines in source file content. */
export function countDebLines(text) {
  return text.split('\n').filter((line) => /^(deb|deb-src)\s/.test(line.trim()))
    .length;
}

/** Parses every `deb`/`deb-src` line into `{uri, suite}`. */
export function parseDebEntries(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    const match = DEB_ENTRY.exec(line.trim());
    if (match) {
      entries.push({ uri: match[1], suite: match[2] });
    }
  }
  return entries;
}

/** The vendor a source file belongs to, by name, or null. */
export function vendorOfFile(name) {
  const suffix = INACTIVE_SUFFIXES.find((entry) => name.endsWith(entry)) ?? '';
  const base = name.slice(0, name.length - suffix.length);
  return VENDOR_SOURCES.find((source) => source.file === base)?.vendor ?? null;
}

/**
 * Reads the apt configuration: `sources.list` and every file in
 * `sources.list.d`, classified active or inactive. Never writes.
 * @param {object} env environment adapter
 * @param {object} [options] `{aptRoot}` overrides `/etc/apt`
 */
export async function readSources(env, options = {}) {
  const aptRoot = options.aptRoot ?? '/etc/apt';
  const listPath = joinPath(aptRoot, 'sources.list');
  const listText = await env.readText(listPath);
  const sourcesList = {
    path: listPath,
    exists: listText !== null,
    debLines: listText === null ? 0 : countDebLines(listText),
    entries: listText === null ? [] : parseDebEntries(listText),
  };
  const dir = joinPath(aptRoot, 'sources.list.d');
  const dirExists = await env.exists(dir);
  const files = [];
  if (dirExists) {
    const entries = await env.list(dir);
    for (const entry of entries
      .filter((item) => item.type === 'file' || item.type === 'symlink')
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const text = await env.readText(entry.path);
      files.push({
        path: entry.path,
        name: entry.name,
        status: inactiveStatus(entry.name) ? 'inactive' : 'active',
        inactiveSuffix: inactiveStatus(entry.name),
        vendor: vendorOfFile(entry.name),
        debLines: text === null ? 0 : countDebLines(text),
      });
    }
  }
  return { sourcesList, dir, dirExists, files };
}

/**
 * Installed package names from `dpkg -l`, for the "packages that depend on
 * a source" check. One executor call; empty set when dpkg is unavailable.
 * @param {object} env environment adapter
 */
export async function installedPackages(env) {
  try {
    const result = await env.run(['dpkg', '-l']);
    if (result.code !== 0) {
      return new Set();
    }
    const names = new Set();
    for (const line of result.stdout.split('\n')) {
      const match = /^ii\s+(\S+)/.exec(line);
      if (match) {
        names.add(match[1]);
      }
    }
    return names;
  } catch {
    return new Set();
  }
}

/** Directory-level findings: the sources dir missing or holding no active list. */
function directoryFindings(sources) {
  if (!sources.dirExists) {
    return [
      {
        kind: 'missing-sources-dir',
        detail: `${sources.dir} does not exist; third-party lists cannot load`,
      },
    ];
  }
  if (sources.files.every((file) => file.status !== 'active')) {
    return [
      {
        kind: 'empty-sources-dir',
        detail: `${sources.dir} holds no active source list`,
      },
    ];
  }
  return [];
}

/** Findings for the official sources.list: absent deb lines or wrong suite. */
function officialFindings(system, sources) {
  const findings = [];
  if (system.supported && sources.sourcesList.debLines === 0) {
    findings.push({
      kind: 'no-official-source',
      detail: `${sources.sourcesList.path} has no usable deb lines for ${system.id || 'this distribution'}`,
    });
  }
  if (system.supported && system.codename) {
    for (const entry of sources.sourcesList.entries) {
      if (
        /ubuntu\.com/.test(entry.uri) &&
        !entry.suite.startsWith(system.codename)
      ) {
        findings.push({
          kind: 'wrong-codename',
          detail: `sources.list uses suite ${entry.suite} but this system is ${system.codename}`,
          path: sources.sourcesList.path,
        });
        break;
      }
    }
  }
  return findings;
}

/**
 * Vendor findings: installed packages whose list is missing or disabled, and
 * active lists whose vendor packages are all gone.
 */
function vendorFindings(sources, installed) {
  const findings = [];
  for (const source of VENDOR_SOURCES) {
    const file = sources.files.find((entry) => entry.vendor === source.vendor);
    const active = file?.status === 'active' && file.debLines > 0;
    const installedForVendor = source.packages.filter((name) =>
      installed.has(name)
    );
    if (!active && installedForVendor.length > 0) {
      findings.push({
        kind: 'vendor-source-missing',
        vendor: source.vendor,
        detail: `${source.vendor} packages are installed (${installedForVendor.join(', ')}) but ${source.file} is missing or disabled`,
      });
    }
    if (active && installedForVendor.length === 0) {
      findings.push({
        kind: 'orphan-repo',
        vendor: source.vendor,
        detail: `${source.file} is active but none of its packages (${source.packages.join(', ')}) are installed; the list and its key can be removed`,
        path: file.path,
      });
    }
  }
  return findings;
}

/**
 * Builds the findings list: what is missing, disabled, orphaned or broken.
 * @param {object} system result of detectSystem
 * @param {object} sources result of readSources
 * @param {Set<string>} installed installed package names
 */
export function buildFindings(system, sources, installed) {
  return [
    ...directoryFindings(sources),
    ...sources.files
      .filter((file) => file.status === 'inactive')
      .map((file) => ({
        kind: 'disabled-list',
        detail: `${file.name} is disabled (${file.inactiveSuffix}); its packages cannot refresh`,
        path: file.path,
      })),
    ...officialFindings(system, sources),
    ...vendorFindings(sources, installed),
  ];
}

/**
 * Home backup directories that hold moved source lists, so the user is told
 * where their third-party lists went. Read-only.
 * @param {object} env environment adapter
 */
export async function findBackupDirs(env) {
  const home = env.currentHome;
  if (!home) {
    return [];
  }
  const found = [];
  for (const name of BACKUP_DIR_NAMES) {
    const dir = joinPath(home, name);
    if (await env.exists(dir)) {
      const entries = await env.list(dir);
      if (entries.some((entry) => entry.name.endsWith('.list'))) {
        found.push(dir);
      }
    }
  }
  return found;
}

/**
 * Read-only diagnosis of the apt registries (#79).
 * @param {object} env environment adapter
 * @param {object} [options] `{aptRoot, osRelease}` test seams
 * @returns {Promise<object>} report
 */
export async function diagnoseRegistries(env, options = {}) {
  const system = await detectSystem(env, options);
  const sources = await readSources(env, options);
  const installed = await installedPackages(env);
  const findings = buildFindings(system, sources, installed);
  for (const dir of await findBackupDirs(env)) {
    findings.push({
      kind: 'backup-found',
      detail: `source lists found in ${dir}; restore them with --restore-from ${dir}`,
      path: dir,
    });
  }
  return {
    schema: 1,
    command: 'registries',
    system,
    sources: {
      sourcesList: sources.sourcesList,
      dir: sources.dir,
      dirExists: sources.dirExists,
      files: sources.files,
    },
    findings,
    healthy: findings.length === 0,
  };
}

/**
 * Regenerates the official Ubuntu source list for a detected system.
 * @param {object} system result of detectSystem
 * @param {string} [mirror] official mirror to use
 */
export function officialSources(system, mirror) {
  const base = mirror ?? UBUNTU_MIRRORS[0];
  const { codename, arch } = system;
  const archTag = arch ? `[arch=${arch}] ` : '';
  return [
    `deb ${archTag}${base} ${codename} main restricted universe multiverse`,
    `deb ${archTag}${base} ${codename}-updates main restricted universe multiverse`,
    `deb ${archTag}${base} ${codename}-security main restricted universe multiverse`,
  ].join('\n');
}

/** Substitutes `$CODENAME` and `$ARCH` in a vendor source line. */
function expandVendorLine(line, system) {
  return line
    .replaceAll('$CODENAME', system.codename)
    .replaceAll('$ARCH', system.arch);
}

/**
 * Validates backup directory content: only apt source lines and comments are
 * accepted, so arbitrary files are never restored as sources.
 * @param {string} text
 */
export function isValidSourceContent(text) {
  return text.split('\n').every((line) => {
    const trimmed = line.trim();
    return (
      trimmed === '' || trimmed.startsWith('#') || SOURCE_LINE.test(trimmed)
    );
  });
}

/** Keyring paths a source content references through `signed-by=`. */
function keyringPaths(content) {
  const paths = new Set();
  for (const match of content.matchAll(SIGNED_BY)) {
    paths.add(match[1]);
  }
  return [...paths];
}

/** The official sources.list rewrite when official sources are broken. */
function officialWrites(system, report, options, aptRoot) {
  if (
    !report.findings.some(
      (finding) =>
        finding.kind === 'no-official-source' ||
        finding.kind === 'wrong-codename'
    )
  ) {
    return [];
  }
  return [
    {
      path: joinPath(aptRoot, 'sources.list'),
      content: officialSources(system, options.mirror),
      reason: 'regenerate official sources for the detected release',
    },
  ];
}

/**
 * Vendor list restores, skipping a vendor when its `signed-by` keyring is
 * missing: a note explains why, and keys are never fabricated.
 */
async function vendorWrites(env, report, options, system, aptRoot, planned) {
  const writes = [];
  const notes = [];
  for (const source of VENDOR_SOURCES) {
    const finding = report.findings.find(
      (entry) =>
        entry.kind === 'vendor-source-missing' && entry.vendor === source.vendor
    );
    if (!finding) {
      continue;
    }
    const content = await vendorContent(env, source, options, system);
    const missing = [];
    for (const keyring of keyringPaths(content)) {
      if (!(await env.exists(keyring))) {
        missing.push(keyring);
      }
    }
    if (missing.length > 0) {
      notes.push(
        `the ${source.vendor} keyring ${missing.join(', ')} is missing; import the vendor key first, then rerun the repair`
      );
      continue;
    }
    writes.push({
      path: joinPath(aptRoot, 'sources.list.d', source.file),
      content,
      reason: `restore the ${source.vendor} source list`,
    });
    planned.add(source.file);
  }
  return { writes, notes };
}

/** Removals for orphan repos and their keyrings, when asked for. */
async function orphanRemovals(env, report) {
  const removals = [];
  for (const finding of report.findings.filter(
    (entry) => entry.kind === 'orphan-repo'
  )) {
    removals.push({ path: finding.path, reason: finding.detail });
    const source = VENDOR_SOURCES.find(
      (entry) => entry.vendor === finding.vendor
    );
    if (source && (await env.exists(source.keyring))) {
      removals.push({
        path: source.keyring,
        reason: `remove the ${source.vendor} keyring`,
      });
    }
  }
  return removals;
}

/**
 * Builds the repair plan: which files are written, which are removed, what
 * they contain and what is backed up first. Never writes; preview only.
 * @param {object} env environment adapter
 * @param {object} report result of diagnoseRegistries
 * @param {object} [options] `{restoreFrom, mirror, aptRoot, removeOrphans}`
 */
export async function planRepair(env, report, options = {}) {
  const { system } = report;
  const aptRoot = options.aptRoot ?? '/etc/apt';
  if (!system.supported) {
    return {
      writes: [],
      removals: [],
      notes: [
        `${system.id || 'unknown'} is not Ubuntu or Debian; regenerate sources manually`,
      ],
    };
  }
  const planned = new Set();
  const writes = officialWrites(system, report, options, aptRoot);
  const vendors = await vendorWrites(
    env,
    report,
    options,
    system,
    aptRoot,
    planned
  );
  writes.push(...vendors.writes);
  if (options.restoreFrom) {
    for (const write of await backupWrites(
      env,
      report,
      options,
      aptRoot,
      planned
    )) {
      writes.push(write);
    }
  }
  const removals = options.removeOrphans
    ? await orphanRemovals(env, report)
    : [];
  return { writes, removals, notes: vendors.notes };
}

/**
 * The content a vendor list is restored with: the explicit backup copy when
 * valid, the verified vendor definition otherwise.
 */
async function vendorContent(env, source, options, system) {
  if (options.restoreFrom) {
    const target = joinPath(options.restoreFrom, source.file);
    const text = await env.readText(target);
    if (text !== null && isValidSourceContent(text)) {
      return text;
    }
  }
  return source.lines.map((line) => expandVendorLine(line, system)).join('\n');
}

/**
 * Valid `.list` files in the backup directory that have no active
 * counterpart in `sources.list.d`, so restored vendors beyond the verified
 * definitions are covered too.
 */
async function backupWrites(env, report, options, aptRoot, planned) {
  const entries = await env.list(options.restoreFrom);
  const writes = [];
  for (const entry of entries
    .filter((item) => item.type === 'file' && item.name.endsWith('.list'))
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (planned.has(entry.name)) {
      continue;
    }
    const active = report.sources.files.find(
      (file) => file.status === 'active' && file.name === entry.name
    );
    if (active) {
      continue;
    }
    const text = await env.readText(entry.path);
    if (text === null || !isValidSourceContent(text)) {
      continue;
    }
    planned.add(entry.name);
    writes.push({
      path: joinPath(aptRoot, 'sources.list.d', entry.name),
      content: text,
      reason: `restore ${entry.name} from ${options.restoreFrom}`,
    });
  }
  return writes;
}

async function backupFile(env, fs, backupRoot, target) {
  const before = await env.readText(target);
  if (before === null) {
    return null;
  }
  await fs.mkdir(backupRoot, { recursive: true });
  const backup = joinPath(backupRoot, baseName(target));
  await fs.writeFile(backup, before);
  return backup;
}

function withTrailingNewline(content) {
  return content.endsWith('\n') ? content : `${content}\n`;
}

/**
 * Applies a repair plan: refuses without root, backs up every file it
 * overwrites or removes, writes the new content, then verifies with
 * `apt-get update` and records the run in the audit log.
 * @param {object} env environment adapter
 * @param {object} plan result of planRepair
 * @param {object} [options] `{backupDir, auditDir, fileFs}`
 */
export async function applyRepair(env, plan, options = {}) {
  if (!(await env.isRoot())) {
    return {
      ok: false,
      applied: [],
      reason: 'repairing apt sources needs root; run again with sudo',
    };
  }
  const fs = options.fileFs ?? fsp;
  const backupRoot = joinPath(
    backupDirectory(options),
    `apt-${new Date().toISOString().replace(/[:.]/g, '-')}`
  );
  const applied = [];
  for (const write of plan.writes) {
    const backup = await backupFile(env, fs, backupRoot, write.path);
    await fs.mkdir(dirName(write.path), { recursive: true });
    await fs.writeFile(write.path, withTrailingNewline(write.content));
    applied.push({ path: write.path, backup, status: 'written' });
  }
  for (const removal of plan.removals) {
    const backup = await backupFile(env, fs, backupRoot, removal.path);
    if (backup) {
      await fs.rm(removal.path, { force: true });
    }
    applied.push({ path: removal.path, backup, status: 'removed' });
  }
  const update = await env.run(['apt-get', 'update']);
  const ok = update.code === 0;
  const result = {
    ok,
    applied,
    backupRoot: applied.length > 0 ? backupRoot : null,
    update: {
      code: update.code,
      output: `${update.stdout ?? ''}${update.stderr ?? ''}`.slice(0, 2000),
    },
    reason: ok ? null : 'apt-get update failed after the repair',
  };
  try {
    result.auditFile = await recordRepairAudit(applied, update, ok, options);
  } catch {
    result.auditError = 'the repair audit record could not be written';
  }
  return result;
}

function recordRepairAudit(applied, update, ok, options) {
  const audit = startAudit('registries', { dryRun: false });
  for (const entry of applied) {
    audit.entries.push({
      id: entry.path,
      status: entry.status,
      backup: entry.backup,
    });
  }
  audit.entries.push({
    id: 'apt-get update',
    status: ok ? 'ok' : 'failed',
    code: update.code,
  });
  return recordAudit(audit, { auditDir: options.auditDir });
}

/**
 * The `registries` API entry point: diagnosis, plus the repair plan when
 * `repair` is set and its application when `apply` is set. Diagnosis never
 * writes; applying needs root and is consented by the caller.
 * @param {object} [options] `{env, repair, apply, restoreFrom, mirror, aptRoot, osRelease}`
 */
export async function registries(options = {}) {
  const env = options.env ?? new LocalEnv();
  const report = await diagnoseRegistries(env, options);
  if (options.repair) {
    report.repair = await planRepair(env, report, options);
    if (options.apply) {
      report.repairResult = await applyRepair(env, report.repair, options);
    }
  }
  return report;
}
