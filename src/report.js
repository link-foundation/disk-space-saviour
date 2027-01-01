import { coverageLines } from './coverage.js';
/**
 * Human-readable rendering of scan reports and audit logs. The JSON forms
 * (`--json`) are the report and audit objects themselves.
 */

import { TIERS, consentFlag, dropNested } from './items.js';
import { formatBytes, formatDuration } from './units.js';

const DEFAULT_LIMIT = 25;

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function manyEnvironments(report) {
  return new Set(report.items.map((item) => item.env)).size > 1;
}

function pad(text, width) {
  return String(text).padStart(width);
}

function percentUsed(disk) {
  const total = disk.used + disk.free;
  return total > 0 ? Math.round((disk.used / total) * 100) : 0;
}

/**
 * One line describing the free space of a volume.
 */
export function formatDisk(disk, label = '') {
  if (!disk) {
    return `${label}free space unknown`;
  }
  const where = disk.path ? `${disk.path}: ` : '';
  return `${label}${where}${formatBytes(disk.free)} free of ${formatBytes(
    disk.used + disk.free
  )} (${percentUsed(disk)}% used)`;
}

function driveEstimate(drive) {
  if (drive.error) {
    return drive.error;
  }
  if (drive.known) {
    return `${formatBytes(drive.known.freeable)} freeable in saved scan`;
  }
  if (
    !drive.totals ||
    (drive.status === 'not searched' && !drive.totals.aggressive.bytes)
  ) {
    return '';
  }
  return `reclaimable ${TIERS.map(
    (tier) => `${tier} ${formatBytes(drive.totals[tier].bytes)}`
  ).join(' · ')}`;
}

export function driveLines(report) {
  const lines = [...(report.driveWarnings ?? [])];
  for (const drive of report.drives ?? []) {
    const { disk } = drive;
    const capacity = disk
      ? `${formatBytes(disk.total ?? disk.used + disk.free)} total, ${formatBytes(disk.used)} used (${percentUsed(disk)}%), ${formatBytes(disk.free)} free`
      : 'capacity unavailable';
    const estimate = driveEstimate(drive);
    const scope = drive.fixedLocations
      ? `, global matches ${drive.fixedLocations}, projects ${drive.projectStatus}`
      : '';
    lines.push(
      `${drive.source} at ${drive.path} (${drive.status}${scope}${drive.readonly ? ', read-only' : ''}): ${capacity}${estimate ? `, ${estimate}` : ''}`
    );
  }
  return lines;
}

function itemLocation(item) {
  if (item.path) {
    const more = item.paths.length > 1 ? ` (+${item.paths.length - 1})` : '';
    const depth =
      item.discoveryDepth === undefined
        ? ''
        : ` (depth ${item.discoveryDepth}, occupied space)`;
    return `${item.path}${more}${depth}`;
  }
  return item.description;
}

function visibleSize(item) {
  return item.totalSizeUnknown || !Number.isFinite(item.totalBytes)
    ? 'total size unknown'
    : `${formatBytes(item.totalBytes)} visible`;
}

function itemLine(item, showEnv) {
  const env = showEnv ? `[${item.envLabel}] ` : '';
  const confirm = item.requiresConfirmation
    ? `  (needs ${consentFlag(item)})`
    : '';
  const storage = item.sizeUnknown
    ? `  (${visibleSize(item)}; may be in an image layer; freeable bytes unknown, excluded from totals)${item.provenBytes ? ` added files ${formatBytes(item.provenBytes)}` : ''}`
    : item.imageBytes
      ? `  (${formatBytes(item.imageBytes)} in image${item.imageRef ? ` ${item.imageRef}` : ''}; 0 B of that data freeable now; remove the stopped container and unused image after the task completes)`
      : '';
  return `  ${pad(formatBytes(item.occupiedBytes ?? item.bytes), 10)}${item.sizeEstimated ? ' (estimated)' : ''}  ${env}${item.rule}  ${itemLocation(item)}${confirm}${storage}`;
}

function limited(lines, limit) {
  if (lines.length <= limit) {
    return lines;
  }
  return [
    ...lines.slice(0, limit),
    `  … ${lines.length - limit} more (use --verbose or --json)`,
  ];
}

function tierSection(report, tier, options) {
  const items = report.items
    .filter((item) => item.tier === tier && item.blockers.length === 0)
    .sort((a, b) => b.bytes - a.bytes);
  if (items.length === 0) {
    return [];
  }
  const showEnv = manyEnvironments(report);
  const bytes = dropNested(items).reduce((sum, item) => sum + item.bytes, 0);
  return [
    '',
    `${tier.toUpperCase()}  ${plural(items.length, 'item')}, ${formatBytes(bytes)}`,
    ...limited(
      items.flatMap((item) => [
        itemLine(item, showEnv),
        ...(item.globalPackages?.length
          ? [
              `      also removes global packages: ${item.globalPackages.join(', ')}`,
            ]
          : []),
      ]),
      options.limit
    ),
  ];
}

function blockedSection(report, options) {
  const items = report.items.filter((item) => item.blockers.length > 0);
  if (items.length === 0) {
    return [];
  }
  const lines = [];
  const showEnv = manyEnvironments(report);
  for (const item of items.sort((a, b) => b.bytes - a.bytes)) {
    lines.push(itemLine(item, showEnv));
    for (const blocker of item.blockers) {
      lines.push(`      blocked: ${blocker}`);
    }
  }
  return [
    '',
    `BLOCKED  ${plural(items.length, 'item')} (kept), ${formatBytes(report.totals.blocked.bytes)} known writable, ${formatBytes(report.totals.blocked.totalBytes ?? report.totals.blocked.bytes)} visible${report.totals.blocked.unknownBytes ? ` (${formatBytes(report.totals.blocked.unknownBytes)} with unknown writable size)` : ''}`,
    ...limited(lines, options.limit * 2),
  ];
}

/**
 * Known clones: du counts shared extents in full; exclusive allocation is
 * unverified, so none of their apparent size is offered as reclaimable.
 */
export function sharedSection(shared) {
  if (!shared?.length) {
    return [];
  }
  const apparent = shared.reduce((sum, item) => sum + item.apparentBytes, 0);
  return [
    '',
    `APFS CLONES (SHARING UNVERIFIED)  ${plural(shared.length, 'item')}, ${formatBytes(apparent)} as du counts it, 0 B counted as reclaimable (APFS clones; exclusive allocation unverified)`,
    ...shared.map(
      (item) =>
        `  ${pad(formatBytes(item.apparentBytes), 10)}  ${item.rule}  ${item.path}  (may share blocks${item.sharedWith ? ` with ${item.sharedWith}` : ' with other clones or snapshots'}; exclusive allocation unverified)`
    ),
  ];
}

function tierBreakdown(tiers) {
  return TIERS.filter((tier) => tiers[tier])
    .map((tier) => `${tier} ${formatBytes(tiers[tier])}`)
    .join(', ');
}

/** One-line warning naming the largest conditions, or null. */
export function conditionsWarning(blocked) {
  const conditions = blocked?.conditions ?? [];
  if (conditions.length === 0) {
    return null;
  }
  const bytes = conditions.reduce((sum, group) => sum + group.bytes, 0);
  const top = conditions
    .slice(0, 3)
    .map((group) => `${group.action} (${formatBytes(group.bytes)})`);
  const more = conditions.length > 3 ? `, ${conditions.length - 3} more` : '';
  return `${formatBytes(bytes)} more frees only once something stops using it: ${top.join('; ')}${more}. See FREEABLE ON CONDITIONS.`;
}

function conditionsWarningLines(blocked) {
  const warning = conditionsWarning(blocked);
  return warning ? [`WARNING: ${warning}`] : [];
}

/** Blocked space grouped by the condition that frees it. */
export function conditionsSection(blocked, options = {}) {
  const conditions = blocked?.conditions ?? [];
  if (conditions.length === 0) {
    return [];
  }
  const lines = conditions.map(
    (group) =>
      `  ${pad(formatBytes(group.bytes), 9)}  ${group.action} (${plural(group.items, 'item')}: ${tierBreakdown(group.tiers)})`
  );
  if (blocked.other?.items) {
    lines.push(
      `  ${pad(formatBytes(blocked.other.bytes), 9)}  kept for other reasons (Git state, still needed, protected or unverifiable): ${plural(blocked.other.items, 'item')}`
    );
  }
  return [
    '',
    'FREEABLE ON CONDITIONS (blocked items free once these happen; rerun dss afterwards)',
    ...limited(lines, options.limit ?? DEFAULT_LIMIT),
  ];
}

function repoSummary(repo) {
  if (repo.error) {
    return `${repo.root}: ${repo.error}`;
  }
  const parts = [];
  if (repo.dirty) {
    parts.push(
      `${repo.dirty} uncommitted${repo.untracked ? ` (${repo.untracked} untracked)` : ''}`
    );
    if (repo.preservedOn) {
      parts.push(`uncommitted work preserved on ${repo.preservedOn}`);
    }
  }
  if (repo.unpushed) {
    parts.push(`${repo.unpushed} unpushed`);
  }
  if (repo.stashes) {
    parts.push(`${repo.stashes} stashed`);
  }
  return `${repo.root}: ${parts.length > 0 ? parts.join(', ') : 'clean and pushed'}`;
}

/** Exit code, OOM flag, end time and task of a stopped container. */
function endedLine(owner) {
  if (!owner || owner.exitCode === null || owner.exitCode === undefined) {
    return null;
  }
  const parts = [
    `exit ${owner.exitCode}${owner.exitReason ? ` (${owner.exitReason})` : ''}`,
  ];
  if (owner.oomKilled) {
    parts.push('OOM killed');
  }
  if (owner.finishedAt) {
    parts.push(`ended ${owner.finishedAt}`);
  }
  if (owner.taskUrl) {
    parts.push(`task ${owner.taskUrl}`);
  }
  return parts.join(', ');
}

function probeDescription({ daemonProbe: probe }) {
  return probe.matchedEnv
    ? `${probe.status} of ${probe.matchedEnv} (${probe.id})`
    : probe.status;
}

function dockerCoverageLines(docker) {
  if (!docker?.containers?.length) {
    return [];
  }
  const lines = docker.skipped
    ? [`  Docker: ${docker.skipped} running targets skipped (partial coverage)`]
    : [];
  for (const entry of docker.containers) {
    if (entry.daemonProbe && entry.state === 'running') {
      lines.push(
        `  ${entry.name}: ${entry.note ?? 'filesystem scanned'}, nested Docker: ${probeDescription(entry)}`
      );
    }
  }
  return lines;
}

function containerLines(container, stoppedItems) {
  const session = container.owner?.session
    ? `session ${container.owner.session}`
    : 'no session label';
  const scanned = container.scanned ? ', scanned via exec' : '';
  const lines = [
    `  ${container.name} (${container.id.slice(0, 12)}) ${container.state}, ${container.image}, ${formatBytes(container.bytes)} written, ${session}${scanned}`,
  ];
  if (container.note) {
    lines.push(`      ${container.note}`);
  }
  const ended = endedLine(container.owner);
  if (ended) {
    lines.push(`      ${ended}`);
  }
  const item = stoppedItems.get(container.id);
  if (container.sizeUnknown) {
    lines.push('      writable layer size unknown');
  }
  if (container.pinnedImage) {
    lines.push(
      `      ${formatBytes(container.pinnedImage.bytes)} unique image bytes pinned by this container (${container.pinnedImage.ref}); after removing it, approve the unused image separately with --remove-image ${container.pinnedImage.ref}`
    );
  }
  if (item?.container?.investigation) {
    lines.push(`      ${item.container.investigation}`);
  }
  for (const repo of item?.container?.repos ?? []) {
    lines.push(`      git ${repoSummary(repo)}`);
  }
  return lines;
}

function lastUseText(user) {
  if (!user) {
    return 'last use unknown';
  }
  const details = [
    user.session && `session ${user.session}`,
    user.taskUrl && `task ${user.taskUrl}`,
    user.finishedAt && `ended ${user.finishedAt}`,
  ].filter(Boolean);
  const more = details.length > 0 ? ` (${details.join(', ')})` : '';
  return `last used by container ${user.container}${more}`;
}

/** Size, creation date, last user and the flag of an unused image. */
function imageLine(item) {
  const { image } = item;
  const created = image.createdAt ? `created ${image.createdAt}, ` : '';
  const consent = item.requiresConfirmation
    ? `, needs ${consentFlag(item)}`
    : '';
  return `  image ${image.ref} (${String(image.id)
    .replace(/^sha256:/, '')
    .slice(
      0,
      12
    )}) unused, ${formatBytes(image.bytes)}, ${created}${lastUseText(image.lastUsedBy)}${consent}`;
}

function investigationSummary(docker, stoppedItems, createdAt) {
  const lines = [];
  const kept = docker.containers.filter(
    (container) => stoppedItems.get(container.id)?.container?.investigation
  );
  if (kept.length) {
    const dates = kept
      .map((container) => Date.parse(container.owner?.finishedAt))
      .filter(Number.isFinite);
    const age = dates.length
      ? `, oldest ${formatDuration(Math.max(0, Date.parse(createdAt) - Math.min(...dates)))}`
      : '';
    lines.push(
      `  ${formatBytes(kept.reduce((sum, container) => sum + container.bytes, 0))} in ${kept.length} containers kept for investigation${age}`
    );
  }
  return lines;
}

function dockerSection(report) {
  const docker = report.docker;
  if (!docker || docker.daemons.length === 0) {
    return [];
  }
  const stoppedItems = new Map(
    report.items
      .filter((item) => item.container)
      .map((item) => [item.container.id, item])
  );
  const lines = [
    '',
    'DOCKER',
    ...investigationSummary(docker, stoppedItems, report.createdAt),
  ];
  for (const daemon of docker.daemons) {
    lines.push(
      `  daemon ${daemon.name} (depth ${daemon.depth}, ${daemon.serverVersion}, ${daemon.driver}) via ${daemon.env}`
    );
  }
  for (const container of docker.containers) {
    lines.push(...containerLines(container, stoppedItems));
  }
  for (const item of report.items.filter((entry) => entry.image)) {
    lines.push(imageLine(item));
  }
  const grouped = new Map();
  for (const hint of docker.hints ?? []) {
    const key = `${(hint.images ?? [hint.image]).join(', ')}\0${hint.hint}`;
    const group = grouped.get(key);
    if (group) {
      group.bytes += hint.bytes;
      group.layers += 1;
    } else {
      grouped.set(key, { ...hint, layers: 1 });
    }
  }
  for (const hint of grouped.values()) {
    lines.push(
      `  hint ${(hint.images ?? [hint.image]).join(', ')}: ${formatBytes(hint.bytes)} in ${hint.layers} layer${hint.layers === 1 ? '' : 's'}, ${hint.hint}`
    );
  }
  for (const volume of docker.volumes ?? []) {
    lines.push(
      `  volume ${volume.name}: ${formatBytes(volume.bytes)}, ${volume.note}`
    );
  }
  return lines;
}

function totalsSection(report) {
  const parts = TIERS.map(
    (tier) => `${tier} ${formatBytes(report.totals[tier].bytes)}`
  );
  const consent = report.totals.consent?.bytes
    ? `; needs explicit consent ${formatBytes(report.totals.consent.bytes)}`
    : '';
  return [
    '',
    `Reclaimable (cumulative): ${parts.join(' · ')}${consent}; blocked ${formatBytes(report.totals.blocked?.bytes ?? 0)}`,
  ];
}

function errorsSection(errors) {
  if (!errors || errors.length === 0) {
    return [];
  }
  return [
    '',
    'ERRORS (scan incomplete)',
    ...errors.map(
      (error) => `  ${error.env} ${error.scanner}: ${error.message}`
    ),
  ];
}

const TIMING_LIMIT = 5;

function phaseList(phases) {
  return phases
    .map(
      (phase) =>
        `${phase.phase} ${(phase.ms / 1000).toFixed(1)}s${phase.count > 1 ? ` ×${phase.count}` : ''}`
    )
    .join(', ');
}

/**
 * Slowest cleanup phases and items. `audit.timings` is a live PhaseTimer
 * while cleaning and a plain array once read back from JSON.
 */
function auditTimingLines(audit, { verbose }) {
  const phases = audit.timings?.toJSON?.() ?? audit.timings ?? [];
  const items = audit.entries
    .filter((entry) => entry.durationMs > 0)
    .sort((a, b) => b.durationMs - a.durationMs);
  const limit = verbose ? Infinity : TIMING_LIMIT;
  const lines = [];
  if (phases.length > 0) {
    lines.push(`  slowest phases: ${phaseList(phases.slice(0, limit))}`);
  }
  for (const entry of items.slice(0, limit)) {
    lines.push(
      `  ${(entry.durationMs / 1000).toFixed(1)}s  ${entry.rule}  ${entry.path ?? entry.description}`
    );
  }
  return lines.length > 0 ? ['', 'TIMINGS', ...lines] : [];
}

/**
 * The slowest phases of each environment, so bottlenecks are visible
 * without debug flags.
 */
function timingLines(report, { verbose }) {
  return report.environments
    .filter((env) => env.timings?.length > 0)
    .map((env) => {
      const phases = verbose ? env.timings : env.timings.slice(0, TIMING_LIMIT);
      const workers = env.jobs ? `, ${env.jobs} workers` : '';
      return `  ${env.label} slowest phases: ${phaseList(phases)}${workers}`;
    });
}

function holderLine(holder) {
  const details = [`${formatBytes(holder.memoryBytes)} memory`];
  if (holder.compressedBytes !== undefined) {
    details.push(`${formatBytes(holder.compressedBytes)} compressed`);
  }
  if (holder.swappedBytes !== undefined) {
    details.push(`${formatBytes(holder.swappedBytes)} swapped`);
  }
  const change = holder.growth?.memoryBytes;
  if (change) {
    details.push(
      `${change > 0 ? '+' : '-'}${formatBytes(Math.abs(change))} since ${new Date(holder.growth.since).toISOString()}`
    );
  }
  const self = holder.self ? ' (this dss run)' : '';
  return `${holder.pid} ${holder.command}${self}: ${details.join(', ')}`;
}

function swapLines(swap, platform) {
  if (!swap) {
    return [];
  }
  platform = swap.platform ?? platform;
  const managed =
    platform === 'darwin'
      ? ' (managed by macOS)'
      : platform === 'linux'
        ? ' (kernel-managed)'
        : '';
  return [
    `Swap: ${formatBytes(swap.used)} used of ${formatBytes(swap.total)}${managed}`,
    ...(swap.warnings ?? []).map((warning) => `WARNING: ${warning}`),
    swap.attribution,
    ...swap.holders.map((holder) => `  ${holderLine(holder)}`),
    swap.advice,
  ];
}

/** Requested roots that were not searched, so coverage gaps are visible. */
function scopeLines(env) {
  const requested = (env.scope?.roots ?? []).filter(
    (root) =>
      ['roots', 'container-roots'].includes(root.source) &&
      root.status !== 'pending'
  );
  return requested.map(
    (root) => `  ${env.label}: root ${root.path} ${root.status}`
  );
}

function environmentStatusLines(env) {
  const lines = (env.notes ?? []).map((note) => `  ${env.label}: ${note}`);
  if (env.scope?.systemAccess === 'non-root') {
    lines.push(
      `  ${env.label}: non-root scan, system storage outside user access was not enumerated`
    );
  }
  if (env.layerReason) {
    lines.push(`  ${env.label}: ${env.layerReason}`);
  }
  if (env.layerSource) {
    lines.push(`  ${env.label}: layer source ${env.layerSource}`);
  }
  if (env.scanStatus === 'goal-reached') {
    lines.push(
      `  ${env.label}: scan stopped after the free-space goal was met`
    );
  } else if (env.scanStatus && env.scanStatus !== 'complete') {
    lines.push(`  ${env.label}: scan incomplete (${env.scanStatus})`);
  }
  if (env.hint) {
    lines.push(`  ${env.label}: ${env.hint}`);
  }
  lines.push(...scopeLines(env));
  return lines;
}

function ruleLines(report) {
  return (report.ruleSummary ?? []).map(
    (r) =>
      `${r.rule} — selected ${r.selected} (${formatBytes(
        r.selectedBytes
      )}), filtered ${r.filtered} (${formatBytes(r.filteredBytes)}), blocked ${
        r.blocked
      } (${formatBytes(r.blockedBytes)}), unmeasured ${
        r.unknown
      } (observed ${formatBytes(r.unknownBytes)}), consent ${formatBytes(
        r.consentBytes
      )}, verified ${formatBytes(r.verifiedBytes)}. ${r.next}`
  );
}
function noReclaimableSpace(report) {
  return TIERS.every((tier) => report.totals?.[tier]?.bytes === 0);
}

function blockedLimit(report, verbose) {
  return verbose || noReclaimableSpace(report) ? Infinity : DEFAULT_LIMIT;
}

/** Terminal diagnostics while stdout remains a structured report. */
export function formatScanDiagnostics(report, options = {}) {
  const limit = blockedLimit(report, options.verbose);
  const lines = [
    ...driveLines(report),
    ...dockerCoverageLines(report.docker),
    ...coverageLines(report.coverage),
    ...ruleLines(report),
    ...swapLines(report.environments[0]?.swap, report.host?.platform),
    ...report.environments.flatMap(environmentStatusLines),
    ...(report.notes ?? []).map((note) => `  ${note}`),
    ...errorsSection(report.errors),
  ];
  if (limit === Infinity) {
    lines.push(...blockedSection(report, { limit }));
  }
  if (noReclaimableSpace(report)) {
    for (const tier of TIERS) {
      lines.push(...tierSection(report, tier, { limit }));
    }
  }
  if (TIERS.every((tier) => report.totals?.[tier])) {
    lines.push(...totalsSection(report));
  }
  return lines.join('\n').trim();
}

/**
 * Renders a scan report.
 * @param {object} report
 * @param {{verbose?: boolean}} [options]
 * @returns {string}
 */
export function formatReport(report, options = {}) {
  const limit = options.verbose ? Infinity : DEFAULT_LIMIT;
  const host = report.environments[0];
  const lines = [
    `disk-space-saviour scan of ${host.label} in ${(report.durationMs / 1000).toFixed(1)}s (report only, nothing was deleted)`,
    ...(report.drives?.length ? [] : [formatDisk(host.disk)]),
    ...driveLines(report),
    ...dockerCoverageLines(report.docker),
    ...coverageLines(report.coverage),
    ...ruleLines(report),
  ];
  lines.push(...swapLines(host.swap, report.host?.platform));
  lines.push(...conditionsWarningLines(report.totals?.blocked));
  for (const tier of TIERS) {
    lines.push(...tierSection(report, tier, { limit }));
  }
  lines.push(...report.environments.flatMap(environmentStatusLines));
  lines.push(
    ...blockedSection(report, { limit: blockedLimit(report, options.verbose) })
  );
  lines.push(...sharedSection(report.shared));
  if (report.notes?.length) {
    lines.push('', 'NOTES', ...report.notes.map((note) => `  ${note}`));
  }
  lines.push(...conditionsSection(report.totals?.blocked, { limit }));
  lines.push(...dockerSection(report));
  lines.push(...errorsSection(report.errors));
  lines.push(...totalsSection(report));
  const timings = timingLines(report, options);
  if (timings.length > 0) {
    lines.push('', 'TIMINGS', ...timings);
  }
  return lines.join('\n');
}

function entryLine(entry) {
  const bytes =
    entry.status === 'removed' ? entry.freedBytes : entry.plannedBytes;
  const estimated = entry.status === 'planned' || entry.freedEstimated;
  const size =
    entry.status === 'skipped'
      ? ''
      : `${formatBytes(bytes ?? 0)}${estimated ? ' (estimated)' : ''}`;
  const reason = entry.reason ? `  (${entry.reason})` : '';
  const location = entry.path ?? entry.description;
  return `  ${entry.status.padEnd(7)} ${pad(size, 10)}  ${entry.rule}  ${location}${reason}`;
}

function plannedEntryLines(entry) {
  if (entry.status !== 'planned') {
    return [entryLine(entry)];
  }
  const lines = [entryLine(entry)];
  for (const { path, allocatedBytes } of entry.plannedPaths ?? []) {
    const size =
      allocatedBytes === null
        ? 'size unknown'
        : `${formatBytes(allocatedBytes)} allocated`;
    lines.push(`      would remove  ${size}  ${JSON.stringify(path)}`);
  }
  if (entry.command) {
    lines.push(`      would run  ${entry.command}`);
  }
  for (const skipped of entry.skippedPaths ?? []) {
    lines.push(
      `      kept  ${JSON.stringify(skipped.path)}  (${skipped.reason})`
    );
  }
  return lines;
}

function statusCounts(env) {
  return ['removed', 'planned', 'skipped', 'failed']
    .filter((status) => env[status] > 0)
    .map((status) => `${env[status]} ${status}`)
    .join(', ');
}

function environmentLines(environments, dryRun) {
  return Object.values(environments ?? {}).map(
    (env) =>
      `  ${env.label}: ${dryRun ? `would free ${formatBytes(env.plannedBytes ?? 0)} (estimated)` : `freed ${formatBytes(env.freedBytes)}${env.freedEstimated ? ' (estimated)' : ''}`}, left ${formatBytes(env.leftBytes)} (${statusCounts(env)})`
  );
}

/**
 * Whether the watched long-running processes survived, per environment.
 */
function healthLines(records) {
  const lines = (records ?? []).map((record) => {
    if (record.stopped) {
      return `  ${record.envLabel}: STOPPED cleaning: ${record.stopped}`;
    }
    if (!record.available) {
      return `  ${record.envLabel}: processes could not be listed`;
    }
    return `  ${record.envLabel}: ${record.watched.length} watched processes still running: ${record.watched.map((proc) => `${proc.name} (pid ${proc.pid})`).join(', ')}`;
  });
  return lines.length > 0 ? ['', 'Task health:', ...lines] : [];
}

function emergencyLines(audit) {
  if (audit.command !== 'emergency') {
    return [];
  }
  const goal = [
    audit.goal.freeBytes === null
      ? null
      : `${formatBytes(audit.goal.freeBytes)} free`,
    audit.goal.untilPercent === null
      ? null
      : `at most ${audit.goal.untilPercent}% used`,
  ]
    .filter(Boolean)
    .join(' and ');
  return [
    `goal: ${goal} on ${audit.path}`,
    formatDisk(audit.diskBefore, 'before: '),
    formatDisk(
      audit.diskAfter,
      audit.dryRun ? 'after (estimated): ' : 'after: '
    ),
    ...(audit.dryRun || !audit.diskAfter
      ? []
      : [
          `change: ${audit.diskAfter.free < audit.diskBefore.free ? '-' : '+'}${formatBytes(Math.abs(audit.diskAfter.free - audit.diskBefore.free))} (observed; includes concurrent filesystem activity)`,
        ]),
    `goal ${audit.goalMet ? 'met' : 'NOT met'}, highest tier used: ${audit.reachedTier ?? 'none'}`,
  ];
}

/**
 * Shell config lines a package-manager removal would delete (dry run) or
 * has deleted (real run), with backups and the new-shell-session note.
 */
function shellLines(audit) {
  const previews = audit.entries.filter((entry) => entry.shellPreview?.length);
  if (previews.length > 0) {
    const lines = ['Shell config lines that would be removed:'];
    for (const entry of previews) {
      for (const line of entry.shellPreview) {
        lines.push(`  ${line.file}:${line.lineNumber}  ${line.text}`);
      }
    }
    return ['', ...lines];
  }
  const edits = audit.entries.filter((entry) => entry.shellEdits?.length);
  if (edits.length === 0) {
    return [];
  }
  const lines = ['Shell config cleaned:'];
  for (const entry of edits) {
    for (const edit of entry.shellEdits) {
      lines.push(
        `  ${edit.removed} ${edit.removed === 1 ? 'line' : 'lines'} removed from ${edit.file} (backup: ${edit.backup})`
      );
    }
  }
  lines.push('  start a new shell session so PATH changes take effect');
  return ['', ...lines];
}

function filesystemLines(filesystems = []) {
  return filesystems.flatMap((record) => {
    const lines = [
      `Available space on ${record.label} (${record.path}):`,
      formatDisk(record.diskBefore, '  before: '),
    ];
    if (!record.diskAfter) {
      return [...lines, '  after: unavailable; change: unavailable'];
    }
    const delta = record.freeBytesDelta;
    lines.push(
      formatDisk(record.diskAfter, '  after: '),
      `  change: ${delta < 0 ? '-' : '+'}${formatBytes(Math.abs(delta))} (observed; includes concurrent filesystem activity)`
    );
    if (record.materialDifference) {
      lines.push(
        `WARNING: observed available-space change differs materially from attributed cleanup (${formatBytes(record.attributedBytes)}${record.freedEstimated ? ', estimated' : ''}); use the observed change for actual capacity recovery. Shared extents, snapshots, delayed reclamation or concurrent writes may affect it.`
      );
    }
    return lines;
  });
}

/**
 * Renders the audit log of `clean` or `emergency`.
 * @param {object} audit
 * @param {{verbose?: boolean}} [options]
 */
/** Warns that a plan built on an incomplete scan misses what it never reached. */
export function incompleteScanLines(incomplete) {
  return (incomplete ?? []).map(
    (env) =>
      `WARNING: the scan of ${env.label} behind this plan stopped early (${env.status}), so items it did not reach were not considered. ${env.status === 'budget-exceeded' ? 'Rerun with a larger --scan-budget (for example --scan-budget 30m).' : 'Check scan errors before retrying.'}`
  );
}

function auditEntryLines(audit, verbose) {
  if (audit.dryRun) {
    return audit.entries.flatMap(plannedEntryLines);
  }
  if (verbose) {
    return audit.entries.map(entryLine);
  }
  const shown = audit.entries.filter((entry) => entry.status !== 'skipped');
  const lines = limited(shown.map(entryLine), DEFAULT_LIMIT * 2);
  const hidden = audit.entries.length - shown.length;
  if (hidden > 0) {
    lines.push(`  ${hidden} skipped (use --verbose to list them)`);
  }
  return lines;
}

export function formatAudit(audit, options = {}) {
  const mode = audit.dryRun ? 'dry run, nothing was deleted' : 'deleting';
  const lines = [
    `disk-space-saviour ${audit.command} (${mode})`,
    ...emergencyLines(audit),
    ...(audit.activityWindowMs === undefined
      ? []
      : [
          audit.activityWindowMs
            ? `Activity window ${formatDuration(audit.activityWindowMs)} (includes descendants, unverifiable operations held)`
            : 'Activity window disabled',
        ]),
    '',
    ...auditEntryLines(audit, options.verbose),
  ];
  if (audit.aborted) {
    lines.push(`  cleanup aborted: ${audit.error ?? 'interrupted'}`);
  }
  lines.push(...shellLines(audit));
  lines.push(
    '',
    'Per environment:',
    ...environmentLines(audit.environments, audit.dryRun)
  );
  lines.push(...healthLines(audit.health));
  lines.push(...auditTimingLines(audit, options));
  lines.push(
    '',
    audit.dryRun
      ? `Would free ${formatBytes(audit.plannedBytes)} (estimated; run with --yes to delete)`
      : `Freed ${formatBytes(audit.freedBytes)}${audit.freedEstimated || audit.entries.some((entry) => entry.freedEstimated) ? ' (estimated)' : ''}`
  );
  lines.push(...filesystemLines(audit.filesystems));
  lines.push(
    ...(audit.sourceCoverage?.partial &&
    JSON.stringify(audit.coverage) !== JSON.stringify(audit.sourceCoverage)
      ? ['Original scan', ...coverageLines(audit.sourceCoverage)]
      : []),
    ...coverageLines(audit.coverage),
    ...(audit.notes ?? []),
    ...ruleLines(audit),
    ...(audit.skippedSelections ?? []).map(
      (s) => `${s.id} — ${s.reasons.join(', ')}. ${s.next}`
    ),
    ...incompleteScanLines(audit.incomplete)
  );
  const conditions = conditionsWarning(audit.blocked);
  if (conditions) {
    lines.push(
      conditions,
      ...conditionsSection(audit.blocked, options).slice(2)
    );
  }
  if (audit.auditError) {
    lines.push(`Audit log: not written (${audit.auditError.message})`);
  } else if (audit.file) {
    lines.push(`Audit log: ${audit.file}`);
  }
  return lines.join('\n');
}
