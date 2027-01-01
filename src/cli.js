/**
 * `dss` command line: scan, clean, emergency and docker subcommands.
 *
 * Deleting needs `--yes`, or an interactive yes on a terminal; without
 * either, `clean` and `emergency` print what they would do (dry run).
 * Every run writes a JSON audit log.
 */

import { promises as fsp, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { URL } from 'node:url';
import { parseArgs } from 'node:util';

import { startAudit, writeAudit } from './audit.js';
import { clean } from './clean.js';
import { ConfigError, loadConfig, optionSchema } from './config.js';
import { runApps } from './mac-apps.js';
import { exitedBlockerPids, pidAlive } from './conditions.js';
import { emergency } from './emergency.js';
import { setTrace, hostExecutor } from './exec.js';
import {
  buildGapReport,
  DEFAULT_GAP_THRESHOLD,
  gapSignature,
  hostIdentity,
  issueBody,
  issueTitle,
} from './gaps.js';
import { createIssue, ghAvailable, searchIssues, GAPS_REPO } from './github.js';
import { reportToLino } from './lino.js';
import { resolveGoal, resolveOptions } from './options.js';
import { driveLines, formatAudit, formatScanDiagnostics } from './report.js';
import { registries } from './registries.js';
import { scan, hasValidIntegrity, sealReport } from './scan.js';
import { usage } from './usage.js';
import { cleanDuringScan } from './fast-clean.js';
import { serveReport } from './view.js';
import { SAMPLE_REPORT } from './viewer/sample-report.js';
import { defaultStateDirectory, loadScan } from './scan-state.js';
import { formatBytes, parseSize } from './units.js';

export const USAGE = `Usage: dss <command> [paths...] [options]

Commands:
  scan [paths...]            Report reclaimable space (never deletes)
  clean [paths...]           Delete what the chosen tier allows
  emergency                  Escalate tiers until a free-space goal is met
  usage [paths...]           Show where space goes on whole volumes: the
                             largest directories and files, what dss can
                             free inside them, APFS volumes (never deletes)
  gaps [paths...]            Report disk usage no scan rule recognises,
                             classified by cause; opt-in issue filing
  registries                 Diagnose apt sources (read-only); --repair
                             previews a repair plan, --yes applies it
  view [report]              Serve a scan report in a browser; demo report
                             when no path is given (stays on this machine)
  docker scan|clean          Only Docker: daemons, containers, nested daemons
  apps remove APP.app       Move explicitly selected macOS apps to Trash
  apps leftovers            Report possible app leftovers (read-only)
  options                    List configurable options, env aliases, defaults
  help, version

Scope:
  --all-drives               scan or usage: search every mounted local drive
  --tier safe|moderate|aggressive   clean up to this tier (clean: safe or
                             moderate; emergency: aggressive)
  --docker / --no-docker     require / skip Docker (default: when reachable)
  --depth N                  Docker nesting depth to recurse into (default 3)
  --recursive                docker: recurse into nested daemons
  --container ID|NAME        limit Docker work to these containers (repeat)
  --container-root PATH      project root inside every scanned container,
                             at any Docker depth; replaces the container
                             defaults (repeat)
  --max-depth N              directory depth for project search (default 6)
  --scan-budget AGE          time budget per filesystem environment
                             (10m; emergency: 2m)
  --only NAME|ID|PATH        only these ecosystems, rules, kinds, item ids,
                             or items inside a path or glob (repeat)
  --exclude PATH|GLOB        never touch matching paths (repeat)
  --safe-only                skip higher-tier global rules and report safe-tier items only
  --temp-projects            search temporary workspaces for project outputs (depth 12)
  --only-root                scan only project rules under the supplied paths
                             (default also checks host locations and Docker)
  --scanner NAME             projects, global, versions, agents, system
  --min-size SIZE            ignore smaller items (default 1M)
  --older-than AGE           keep fresh descendants (default 1h, 0 disables)
                             hold commands unable to enforce the window
  --inactive AGE             idle time before agent scratch counts as abandoned (30d)
  --journal-keep SIZE        journald size to keep (512M)
  --ignore-unreadable        skip uncertainty from processes whose open files
                             cannot be inspected and report filesystem
                             permission skips as nonfatal notes

Goals (emergency):
  --free SIZE                at least SIZE available, e.g. 20G
  --until N%                 at most N% used, e.g. 80%
  --path PATH                volume to watch (default /)

Consent:
  -y, --yes                  delete without asking (non-interactive use)
  --dry-run                  never delete, show the plan
  --remove-stopped-containers  allow docker rm of verified stopped containers
  --investigation-max-age AGE  lift investigation holds older than AGE (opt-in)
  --remove-vscode-extensions  allow removing VS Code extensions no editor uses
  --remove-vscode-user-data   allow removing VS Code settings and workspace
                             state no editor uses
  --remove-jetbrains-toolbox-apps
                             allow removing JetBrains IDE builds installed by
                             Toolbox
  --remove-steam-data         allow removing Steam client data and launcher
                             links (games and saves are lost)
  --remove-python-packages    allow removing globally installed pip packages
  --remove-run-logs           allow deleting potentially unique GitHub log ZIPs
  --remove-pixi               allow removing the Pixi installation (~/.pixi)
  --remove-homebrew           allow removing the Homebrew prefix; run the
                              official uninstall script first when possible
  --clean-shell-config        remove pixi/brew PATH and shellenv lines from
                              shell config files, writing backups first
  --remove-container ID|NAME  remove this stopped container, even one kept
                             for investigation (repeat)
  --remove-image REF         remove this unused image (repo:tag or id;
                             repeat), never implied by a tier
  --include-volumes          list unattached volumes for manual review
  --allow-dirty-repos        allow dirty host repositories (dangerous)
  --allow-dirty-container ID  override verified Git work in this container

Performance:
  --jobs N, --workers N      background worker pool size (default: the
                             physical core count; 1 forces serial work)

Configuration:
  -c, --configuration FILE   read options from FILE (.lenv or .lino)
  Precedence, highest first: CLI flags, DSS_* environment, the
  --configuration file, cwd .lenv, cwd .lino, defaults. Consent flags
  stay CLI-only; \`dss options\` lists every configurable option.

Gaps:
  --baseline FILE            gaps/usage: compare with a specific scan or audit JSON
  --gap-min-size SIZE        report unrecognised usage at least SIZE
                             (default 100M)
  --create-issue             file a redacted issue for the gaps in the dss
                             repository; never without this flag, and
                             --dry-run previews the filing without posting

Registries:
  --repair                   include the apt repair plan with registries
  --restore-from DIR         restore third-party lists from this backup
                             directory; content is validated first
  --mirror URL               official mirror for regenerated sources
  --remove-orphans           plan removal of orphan repos and their keyrings

One-time reviewed cleanup:
  clean --force              inspect including below-threshold paths
  --include ID|PATH|rule:NAME|all  exact selection (repeatable)
  --omit SELECTOR            exclude a subtree even under a selected parent
  --runtime                  allow verified isolated runtime components
  --review-legacy            accept unverified formal-ai legacy cache loss
  --unused-for AGE           require recorded last use older than AGE
  --trim SIZE                stop after selecting SIZE allocated file bytes
  --save-plan FILE           write a private preview and print its digest
  --apply-plan FILE --approve DIGEST --yes  apply only reviewed targets

Output:
  Default: Links Notation (docs/links-notation.md); --json for JSON.
  --json                     print the report or audit log as JSON
  --report FILE              clean: use a report saved by scan --json
  --from FILE                clean/emergency: reuse a scan or audit JSON
  --fresh                    bypass the recent scan and persistent index
  --cache-dir DIR            scan state (default: XDG state directory)
  --audit-dir DIR            audit logs ($DSS_AUDIT_DIR)
  --backup-dir DIR           container log backups ($DSS_BACKUP_DIR)
  --verbose                  list everything and trace commands (DSS_DEBUG=1)
  -h, --help, --version`;

const REVIEW_OPTIONS = {
  force: { type: 'boolean' },
  include: { type: 'string', multiple: true },
  omit: { type: 'string', multiple: true },
  'save-plan': { type: 'string' },
  'apply-plan': { type: 'string' },
  approve: { type: 'string' },
  'review-legacy': { type: 'boolean' },
  runtime: { type: 'boolean' },
  trim: { type: 'string' },
  'unused-for': { type: 'string' },
};
const OPTIONS = {
  ...REVIEW_OPTIONS,
  'all-drives': { type: 'boolean' },
  json: { type: 'boolean' },
  verbose: { type: 'boolean' },
  docker: { type: 'boolean' },
  'no-docker': { type: 'boolean' },
  depth: { type: 'string' },
  recursive: { type: 'boolean' },
  container: { type: 'string', multiple: true },
  'container-root': { type: 'string', multiple: true },
  'max-depth': { type: 'string' },
  'scan-budget': { type: 'string' },
  only: { type: 'string', multiple: true },
  exclude: { type: 'string', multiple: true },
  scanner: { type: 'string', multiple: true },
  'min-size': { type: 'string' },
  'gap-min-size': { type: 'string' },
  baseline: { type: 'string' },
  repair: { type: 'boolean' },
  'restore-from': { type: 'string' },
  mirror: { type: 'string' },
  'remove-orphans': { type: 'boolean' },
  'older-than': { type: 'string' },
  'stale-age': { type: 'string' },
  inactive: { type: 'string' },
  'journal-keep': { type: 'string' },
  tier: { type: 'string' },
  free: { type: 'string' },
  until: { type: 'string' },
  path: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  'create-issue': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'remove-stopped-containers': { type: 'boolean' },
  'remove-vscode-extensions': { type: 'boolean' },
  'remove-vscode-user-data': { type: 'boolean' },
  'remove-jetbrains-toolbox-apps': { type: 'boolean' },
  'remove-steam-data': { type: 'boolean' },
  'remove-python-packages': { type: 'boolean' },
  'remove-run-logs': { type: 'boolean' },
  'remove-pixi': { type: 'boolean' },
  'remove-homebrew': { type: 'boolean' },
  'clean-shell-config': { type: 'boolean' },
  'investigation-max-age': { type: 'string' },
  'remove-container': { type: 'string', multiple: true },
  'remove-image': { type: 'string', multiple: true },
  'remove-unused-images': { type: 'boolean' },
  'include-volumes': { type: 'boolean' },
  'allow-dirty-repos': { type: 'boolean' },
  'allow-dirty-container': { type: 'string', multiple: true },
  'safe-only': { type: 'boolean' },
  'temp-projects': { type: 'boolean' },
  'only-root': { type: 'boolean' },
  'ignore-unreadable': { type: 'boolean' },
  'no-native': { type: 'boolean' },
  jobs: { type: 'string' },
  workers: { type: 'string' },
  report: { type: 'string' },
  from: { type: 'string' },
  'no-open': { type: 'boolean' },
  fresh: { type: 'boolean' },
  'cache-dir': { type: 'string' },
  'audit-dir': { type: 'string' },
  'backup-dir': { type: 'string' },
  configuration: { type: 'string', short: 'c' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

const TIER_NAMES = new Set(['safe', 'moderate', 'aggressive']);

class UsageError extends Error {}

function readVersion() {
  const packageUrl = new URL('../package.json', import.meta.url);
  return JSON.parse(readFileSync(packageUrl, 'utf8')).version;
}

function dockerMode(values) {
  if (values['no-docker']) {
    return false;
  }
  return values.docker ? true : null;
}

function integer(value, flag) {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new UsageError(`${flag} must be a non-negative integer`);
  }
  return parsed;
}

function tierOf(values) {
  if (values.tier !== undefined && !TIER_NAMES.has(values.tier)) {
    throw new UsageError(
      `--tier must be safe, moderate or aggressive, got ${values.tier}`
    );
  }
  return values.tier;
}

function jobsOf(values) {
  const raw = values.jobs ?? values.workers;
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError('--jobs must be an integer of at least 1');
  }
  return parsed;
}

/**
 * Maps parsed flags to library options.
 * @param {object} values parseArgs values
 * @param {string[]} paths positional roots
 */
export function toOptions(values, paths = []) {
  return {
    tempProjects: values['temp-projects'],
    allDrives: values['all-drives'],
    roots: paths.length > 0 ? paths : null,
    containerRoots: values['container-root'],
    docker: dockerMode(values),
    dockerDepth: integer(values.depth, '--depth'),
    containers: values.container,
    maxDepth: integer(values['max-depth'], '--max-depth'),
    scanBudget: values['scan-budget'],
    safeOnly: values['safe-only'],
    only: values.only,
    exclude: values.exclude,
    scanners: values.scanner,
    minSize: values['min-size'],
    staleAge: values['older-than'] ?? values['stale-age'],
    inactive: values.inactive,
    journalKeep: values['journal-keep'],
    tier: tierOf(values),
    free: values.free,
    until: values.until,
    path: values.path,
    removeStoppedContainers: values['remove-stopped-containers'],
    removeVscodeExtensions: values['remove-vscode-extensions'],
    removeVscodeUserData: values['remove-vscode-user-data'],
    removeJetbrainsToolboxApps: values['remove-jetbrains-toolbox-apps'],
    removeSteamData: values['remove-steam-data'],
    removePythonPackages: values['remove-python-packages'],
    removeRunLogs: values['remove-run-logs'],
    removePixi: values['remove-pixi'],
    removeHomebrew: values['remove-homebrew'],
    cleanShellConfig: values['clean-shell-config'],
    investigationMaxAge: values['investigation-max-age'],
    removeContainers: values['remove-container'],
    removeImages: values['remove-image'],
    includeVolumes: values['include-volumes'],
    allowDirtyRepos: values['allow-dirty-repos'],
    allowDirtyContainers: values['allow-dirty-container'],
    ignoreUnreadable: values['ignore-unreadable'],
    noNative: values['no-native'],
    jobs: jobsOf(values),
    auditDir: values['audit-dir'],
    backupDir: values['backup-dir'],
    cacheDir: values.fresh
      ? false
      : (values['cache-dir'] ?? defaultStateDirectory()),
  };
}

/**
 * Fills in options the CLI did not set from config files and environment.
 * Unset CLI options are `undefined`, so CLI arguments always win.
 * @param {object} values parseArgs values
 * @param {Record<string, unknown>} configValues resolved config values
 */
function applyConfig(values, configValues) {
  const merged = { ...values };
  for (const [name, value] of Object.entries(configValues)) {
    if (merged[name] === undefined) {
      merged[name] = value;
    }
  }
  return merged;
}

/**
 * Splits argv into a command, positionals and flag values.
 * `dss docker scan` becomes command `docker-scan`.
 */
export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  if (values['remove-unused-images']) {
    throw new UsageError(
      '--remove-unused-images is not supported: approve each image with --remove-image REF'
    );
  }
  let [command = 'help', ...rest] = positionals;
  if (values.version) {
    command = 'version';
  } else if (values.help) {
    command = 'help';
  }
  if (command === 'docker') {
    const [sub = 'scan', ...paths] = rest;
    if (sub !== 'scan' && sub !== 'clean') {
      throw new UsageError(`Unknown docker command: ${sub}`);
    }
    command = `docker-${sub}`;
    rest = paths;
  }
  if (
    values['all-drives'] &&
    (!['scan', 'usage'].includes(command) || rest.length)
  ) {
    throw new UsageError(
      '--all-drives requires scan or usage without positional paths'
    );
  }
  if (
    Object.keys(REVIEW_OPTIONS).some((k) => values[k] !== undefined) &&
    (!values.force || !['clean', 'docker-clean'].includes(command))
  ) {
    throw new UsageError('Review options require clean --force');
  }
  return { command, paths: rest, values };
}

function dockerOnly(options, values) {
  const nested = values.recursive ? 3 : 1;
  return {
    ...options,
    host: false,
    docker: true,
    dockerDepth: options.dockerDepth ?? nested,
  };
}

/**
 * Summary of a scan for the audit log.
 */
export function scanAudit(report) {
  return startAudit('scan', {
    dryRun: true,
    report,
    entries: report.items.map((item) => ({
      id: item.id,
      env: item.env,
      rule: item.rule,
      tier: item.tier,
      path: item.path,
      bytes: item.bytes,
      status: item.blockers.length > 0 ? 'blocked' : 'found',
      reason: item.blockers.join('; ') || item.reason,
    })),
  });
}

/**
 * Terminal I/O used by the CLI; tests pass their own.
 */
export function processIo() {
  return {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    async ask(question) {
      const rl = createInterface({
        input: process.stdin,
        output: process.stderr,
      });
      try {
        return (await rl.question(question)).trim();
      } finally {
        rl.close();
      }
    },
  };
}

const API = {
  scan,
  clean,
  emergency,
  cleanDuringScan,
  usage,
  registries,
  view: serveReport,
};

class Cli {
  constructor(io, api) {
    this.io = io;
    this.api = api;
  }

  print(values, json) {
    this.io.stdout(
      values.json ? JSON.stringify(json, null, 2) : reportToLino(json)
    );
  }

  options(values) {
    this.print(values, optionSchema(OPTIONS));
    return 0;
  }

  async scan(options, values) {
    const report = await this.api.scan(options);
    return this.printScan(report, options, values);
  }

  async usage(options, values) {
    const report = await this.api.usage({
      baseline: values.baseline ?? values.from,
      roots: options.roots,
      allDrives: options.allDrives,
      // Without --min-size the tree shows directories of 1% of a root.
      minSize: values['min-size'] ? parseSize(values['min-size']) : undefined,
      verbose: values.verbose,
      signal: options.signal,
      auditDir: options.auditDir,
      jobs: options.jobs,
      onUsageProgress: (progress) =>
        this.io.stderr(
          `[usage] ${progress.root}: ${Math.round(progress.elapsedMs / 1000)}s, ${progress.entries.toLocaleString('en-US')} entries, at ${progress.at ?? progress.root}`
        ),
    });
    this.print(values, report);
    if (!values.json && report?.drives) {
      this.io.stderr(driveLines(report).join('\n'));
    }
    return report?.drives?.some((drive) => drive.error) ? 1 : 0;
  }

  /**
   * `dss view [report]`: serve a report in a browser; demo report when no
   * path is given. The server stays up until interrupted.
   */
  async view(options, values) {
    const file = values.report ?? values.from ?? options.roots?.[0];
    let report = SAMPLE_REPORT;
    if (file) {
      const saved = JSON.parse(await fsp.readFile(file, 'utf8'));
      report = saved.report?.schema ? saved.report : saved;
      if (!Array.isArray(report.items)) {
        throw new UsageError(`${file} is not a dss report (no items array)`);
      }
    }
    await this.api.view(report, {
      demo: !file,
      noOpen: values['no-open'],
      io: this.io,
      signal: options.signal,
    });
    return 0;
  }

  /**
   * `dss gaps`: report disk usage no scan rule recognises, classified by
   * cause. `--create-issue` optionally files a redacted issue (opt-in).
   */
  async gaps(options, values) {
    let threshold = DEFAULT_GAP_THRESHOLD;
    if (values['gap-min-size']) {
      try {
        threshold = parseSize(values['gap-min-size']);
      } catch {
        throw new UsageError(
          `--gap-min-size must be a size like 100M, got ${values['gap-min-size']}`
        );
      }
    }
    const report = await this.api.usage({
      baseline: values.baseline ?? values.from,
      roots: options.roots,
      minSize: values['min-size'] ? parseSize(values['min-size']) : threshold,
      verbose: values.verbose,
      signal: options.signal,
      auditDir: options.auditDir,
      jobs: options.jobs,
      onUsageProgress: (progress) =>
        this.io.stderr(
          `[gaps] ${progress.root}: ${Math.round(progress.elapsedMs / 1000)}s, ${progress.entries.toLocaleString('en-US')} entries, at ${progress.at ?? progress.root}`
        ),
    });
    const gapReport = buildGapReport(report, { threshold });
    this.print(values, gapReport);
    if (gapReport.unverified.length) {
      this.io.stderr(
        `${gapReport.unverified.length} unverified paths excluded from gaps and issue reporting. Use --baseline FILE with a complete scan.`
      );
    }
    if (values['create-issue'] && gapReport.gaps.length) {
      await this.reportGaps(gapReport, values, options);
    }
    return 0;
  }

  /**
   * File (or preview) an issue for a gap report. Never posts without the
   * explicit `--create-issue` flag; deduplicates against existing issues and
   * redacts home, user and host before posting.
   */
  async reportGaps(gapReport, values, options) {
    const executor = options.runner ?? hostExecutor();
    const identity = options.identity ?? hostIdentity();
    const version = readVersion();
    const title = issueTitle(gapReport);
    const body = issueBody(gapReport, {
      version,
      platform: gapReport.platform,
      identity,
    });
    if (!(await ghAvailable(executor))) {
      this.io.stderr(
        'gh is not installed or not runnable; install GitHub CLI, or file this issue manually:'
      );
      this.io.stderr(`\n${title}\n\n${body}`);
      return;
    }
    const query = `"Unrecognised disk usage" ${gapSignature(gapReport)}`;
    const search = await searchIssues(executor, GAPS_REPO, query);
    if (search.ok && search.issues.length > 0) {
      this.io.stderr(
        `A similar issue already exists; not filing a duplicate: ${search.issues[0].url}`
      );
      return;
    }
    if (values['dry-run']) {
      this.io.stderr(`Dry run: would file "${title}" in ${GAPS_REPO}:`);
      this.io.stderr(`\n${body}`);
      return;
    }
    const created = await createIssue(executor, GAPS_REPO, { title, body });
    if (created.ok) {
      this.io.stderr(`Filed issue: ${created.url}`);
    } else {
      this.io.stderr(
        `Could not file the issue (${created.error}); here is the report:`
      );
      this.io.stderr(`\n${title}\n\n${body}`);
    }
  }

  /**
   * `dss registries`: read-only apt source diagnosis; `--repair` adds the
   * repair plan and `--yes` applies it with backups (root required).
   */
  async registries(options, values) {
    if (values.yes && !values.repair) {
      throw new UsageError('--yes needs --repair: there is nothing to apply');
    }
    const report = await this.api.registries({
      repair: values.repair,
      apply: Boolean(values.repair && values.yes),
      restoreFrom: values['restore-from'],
      mirror: values.mirror,
      removeOrphans: values['remove-orphans'],
      auditDir: options.auditDir,
      backupDir: options.backupDir,
    });
    this.print(values, report);
    if (report.repairResult && !report.repairResult.ok) {
      return 1;
    }
    return 0;
  }

  async printScan(report, options, values) {
    const audit = scanAudit(report);
    if (options.audit !== false) {
      try {
        await writeAudit(audit, options);
      } catch (error) {
        report.audit = { file: null, error: error.message, code: error.code };
        this.io.stderr(`Audit log: not written (${error.message})`);
      }
    }
    this.print(values, report);
    if (!values.json) {
      const diagnostics = formatScanDiagnostics(report, {
        verbose: values.verbose,
      });
      if (diagnostics) {
        this.io.stderr(diagnostics);
      }
      if (audit.file) {
        this.io.stderr(`Audit log: ${audit.file}`);
      }
      this.io.stderr(
        options.tempProjects || values['only-root'] || values['all-drives']
          ? 'Preview these items with `dss clean --from FILE --tier safe --dry-run` using the scan audit file.'
          : 'Run `dss clean --tier safe` to see the plan, add --yes to delete.'
      );
    }
    return report.aborted ? 130 : report.errors.length > 0 ? 1 : 0;
  }

  async loadReport(options, values) {
    const file = values.from ?? values.report;
    if (!file) {
      const recent = await loadScan(resolveOptions(options));
      const exited = recent ? exitedBlockerPids(recent, pidAlive) : [];
      if (exited.length > 0) {
        this.io.stderr(
          `Scanning again: processes that blocked items in the scan from ${recent.createdAt} exited (pid ${exited.slice(0, 5).join(', ')}${exited.length > 5 ? ', …' : ''}).`
        );
      } else if (recent) {
        this.io.stderr(
          `Reusing scan from ${recent.createdAt}; planned items will be checked before deletion.`
        );
        return recent;
      }
      return this.api.scan(options);
    }
    const saved = JSON.parse(await fsp.readFile(file, 'utf8'));
    const report = saved.report?.schema ? saved.report : saved;
    if (values.fresh) {
      this.io.stderr(
        `Revalidating the report from ${file} because --fresh was given.`
      );
      return report;
    }
    if (hasValidIntegrity(report)) {
      this.io.stderr(
        `Using the report from ${file} without a re-scan (integrity verified); pass --fresh to revalidate.`
      );
      return sealReport(report);
    }
    this.io.stderr(
      `The report from ${file} has no valid integrity digest; revalidating it before cleaning. Pass --fresh to make this explicit.`
    );
    return report;
  }

  confirmItem() {
    return async (item) => {
      const owner = item.container?.owner?.session
        ? `, session ${item.container.owner.session}`
        : '';
      // Disclose the consequence of this one item before asking (#81): what
      // removal deletes and what the official uninstall path preserves.
      const lines = [
        `Remove ${item.description} (${formatBytes(item.bytes)}${owner})?`,
      ];
      if (item.reason) {
        lines.push(`  ${item.reason}`);
      }
      const answer = await this.io.ask(`${lines.join('\n')} [y/N] `);
      return /^y(es)?$/i.test(answer);
    };
  }

  /**
   * Decides between deleting and a dry run, asking on a terminal.
   * @param {(extra: object) => Promise<object>} run
   */
  async consent(values, run) {
    if (values['dry-run']) {
      return run({ dryRun: true });
    }
    if (values.yes) {
      return run({ dryRun: false });
    }
    if (!this.io.interactive) {
      this.io.stderr('Dry run: pass --yes to delete non-interactively.');
      return run({ dryRun: true });
    }
    const plan = await run({ dryRun: true, audit: false });
    this.io.stderr(formatAudit(plan, { verbose: values.verbose }));
    const answer = await this.io.ask('Delete the planned items? [y/N] ');
    if (!/^y(es)?$/i.test(answer)) {
      this.io.stderr('Nothing was deleted.');
      return run({ dryRun: true });
    }
    return run({
      dryRun: false,
      confirm: this.confirmItem(),
      approvedIds: plan.entries
        .filter((entry) => entry.status === 'planned')
        .map((entry) => entry.id),
    });
  }

  async clean(options, values) {
    if (values.force) {
      const { reviewCommand } = await import('./review.js');
      return reviewCommand(this, options, values);
    }
    if (
      this.api.cleanDuringScan &&
      !values.report &&
      !values.from &&
      !this.io.interactive
    ) {
      const recent = await loadScan(resolveOptions(options));
      if (!recent) {
        const result = await this.consent(values, (extra) =>
          this.api.cleanDuringScan({
            ...options,
            ...extra,
            streaming: options.docker !== false,
          })
        );
        if (result.report.aborted) {
          return this.printScan(result.report, options, values);
        }
        return this.printClean(result.audit, values);
      }
    }
    const report = await this.loadReport(options, values);
    if (report.aborted) {
      return this.printScan(report, options, values);
    }
    const audit = await this.consent(values, (extra) =>
      this.api.clean(report, { ...options, ...extra })
    );
    return this.printClean(audit, values);
  }

  printClean(audit, values) {
    this.print(values, audit);
    if (
      audit.dryRun &&
      !values.json &&
      (values['dry-run'] || !this.io.interactive)
    ) {
      this.io.stderr(formatAudit(audit, { verbose: values.verbose }));
    }
    return audit.aborted ||
      audit.entries.some((entry) => entry.status === 'failed')
      ? 1
      : 0;
  }

  async emergency(options, values) {
    // A full disk cannot wait for a complete walk.
    options = { ...options, scanBudget: options.scanBudget ?? '2m' };
    try {
      resolveGoal(options);
    } catch (error) {
      throw new UsageError(error.message);
    }
    if (
      this.api === API &&
      !values.report &&
      !values.from &&
      !this.io.interactive
    ) {
      const recent = await loadScan(resolveOptions(options));
      const audit = await this.consent(values, (extra) =>
        this.api.emergency({
          ...options,
          ...(recent ? { report: recent } : {}),
          ...extra,
        })
      );
      if (audit.scanReport?.aborted) {
        return this.printScan(audit.scanReport, options, values);
      }
      this.print(values, audit);
      return audit.entries.some((entry) => entry.status === 'failed')
        ? 1
        : audit.goalMet
          ? 0
          : 3;
    }
    const report = await this.loadReport(options, values);
    if (report.aborted) {
      return this.printScan(report, options, values);
    }
    const audit = await this.consent(values, (extra) =>
      this.api.emergency({ ...options, report, ...extra })
    );
    this.print(values, audit);
    if (audit.entries.some((entry) => entry.status === 'failed')) {
      return 1;
    }
    return audit.goalMet ? 0 : 3;
  }
}

function dropUndefined(options) {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  );
}

function applyRootScope(command, options, values) {
  // Audits can be consumed by usage, gaps or clean from another directory.
  if (options.roots && ['scan', 'clean', 'emergency'].includes(command)) {
    options.roots = options.roots.map((root) => resolve(root));
  }
  if (!values['only-root']) {
    return;
  }
  if (command !== 'scan' || !options.roots?.length) {
    throw new UsageError('--only-root requires scan with at least one path');
  }
  options.scanners = ['projects'];
  options.docker = false;
}

function dispatch(cli, command, options, values) {
  switch (command) {
    case 'scan':
      return cli.scan(options, values);
    case 'clean':
      return cli.clean(options, values);
    case 'emergency':
      return cli.emergency(options, values);
    case 'usage':
      return cli.usage(options, values);
    case 'gaps':
      return cli.gaps(options, values);
    case 'registries':
      return cli.registries(options, values);
    case 'view':
      return cli.view(options, values);
    case 'docker-scan':
      return cli.scan(dockerOnly(options, values), values);
    case 'docker-clean':
      return cli.clean(dockerOnly(options, values), values);
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

/**
 * Runs the CLI.
 * @param {string[]} argv arguments after the program name
 * @param {{io?: object, api?: object, env?: Record<string, string|undefined>,
 *   runner?: object, identity?: object}} [deps]
 * @returns {Promise<number>} exit code: 0 ok, 1 error or failed deletion,
 *   2 usage error, 3 emergency goal not met
 */
/**
 * Commands that need no config or options: help, version and options.
 * Returns the exit code, or null when the command needs the full pipeline.
 */
function runSimpleCommand(command, values, io, deps) {
  if (command === 'help') {
    io.stdout(USAGE);
    return 0;
  }
  if (command === 'version') {
    io.stdout(readVersion());
    return 0;
  }
  if (command === 'options') {
    return new Cli(io, deps.api ?? API).options(values);
  }
  return null;
}

export async function runCli(argv, deps = {}) {
  const io = deps.io ?? processIo();
  try {
    if (argv[0] === 'apps') {
      return await runApps(argv.slice(1), io, deps.signal);
    }
    const { command, paths, values } = parseCli(argv);
    const simple = runSimpleCommand(command, values, io, deps);
    if (simple !== null) {
      return simple;
    }
    if (values.verbose) {
      setTrace(true);
    }
    const { values: fromConfig } = loadConfig({
      configuration: values.configuration,
      env: deps.env ?? process.env,
    });
    const options = dropUndefined(
      toOptions(applyConfig(values, fromConfig), paths)
    );
    applyRootScope(command, options, values);
    if (deps.signal) {
      options.signal = deps.signal;
    }
    if (deps.runner) {
      options.runner = deps.runner;
    }
    if (deps.identity) {
      options.identity = deps.identity;
    }
    if (values.json) {
      options.onRecheckProgress = ({ checked, total, elapsedMs }) =>
        io.stderr(
          `[recheck] ${checked}/${total} checked, ${Math.round(elapsedMs / 1000)}s elapsed`
        );
    }
    options.onScanProgress = (progress) =>
      io.stderr(
        `[scan] ${progress.env}: ${progress.scanner}${ruleProgress(progress)}, ${Math.round(progress.elapsedMs / 1000)}s, ${progress.candidates ?? progress.items} candidates, ${progress.filesSized ?? 0} files sized, ${progress.directoriesSized ?? 0} directories sized (${progress.status})`
      );
    return await dispatch(
      new Cli(io, deps.api ?? API),
      command,
      options,
      values
    );
  } catch (error) {
    io.stderr(`dss: ${error.message}`);
    if (error instanceof UsageError || error instanceof ConfigError) {
      io.stderr('Run `dss --help` for usage.');
      return 2;
    }
    return 1;
  }
}

function ruleProgress({ rule, phase, remaining }) {
  if (!rule) {
    return '';
  }
  const count =
    remaining === undefined ? '' : ` (${remaining} paths remaining)`;
  return ` ${phase} ${rule}${count}`;
}
