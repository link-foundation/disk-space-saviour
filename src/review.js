import { URL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { hostExecutor, containerExecutor, trace } from './exec.js';
import { chainBlocker } from './docker/desktop.js';
import { DockerCli } from './docker/cli.js';
import { consentFlag } from './items.js';
import { parseSize, parseDuration } from './units.js';
import { startAudit, writeAudit } from './audit.js';
import { resolveOptions } from './options.js';
import { Cleaner, wantedItems } from './clean.js';

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const schema = 'dss/review/1';

function selection(values) {
  return {
    include: values.include ?? [],
    exclude: [...(values.omit ?? []), ...(values.exclude ?? [])],
    runtime: Boolean(values.runtime),
    legacy: Boolean(values['review-legacy']),
    trim: values.trim ? parseSize(values.trim) : null,
    unused: values['unused-for']
      ? Date.now() - parseDuration(values['unused-for'])
      : null,
  };
}

async function connect(env) {
  let executor = hostExecutor();
  const chain = env.chain ?? [];
  if (!chain.length) {
    if (env.kind !== 'host' || env.id !== 'host') {
      throw new Error('No verified host or container identity');
    }
    return executor;
  }
  const reason = await chainBlocker(executor, chain);
  if (reason) {
    throw new Error(reason);
  }
  for (const hop of chain) {
    const [current] = await new DockerCli(executor).inspect([hop.containerId]);
    if (!hop.startedAt || current?.State?.StartedAt !== hop.startedAt) {
      throw new Error('Container generation changed or unavailable');
    }
    executor = containerExecutor(executor, hop.containerId);
  }
  return executor;
}

function describe(item, options) {
  const consent =
    item.requiresConfirmation && options[item.requiresConfirmation] !== true
      ? consentFlag(item)
      : null;
  return {
    id: item.id,
    rule: item.rule,
    kind: item.kind,
    paths: item.paths ?? [],
    consent,
    blockers: item.blockers,
    reason: item.reason,
    action: item.action?.type,
    bytes: item.bytes,
  };
}

function unavailable(items, reason) {
  return items.map((item) => ({
    id: item.id,
    path: item.paths[0],
    category: item.kind,
    allocated: item.bytes,
    hold: reason,
    action: 'retain',
    status: 'skipped',
  }));
}

async function inspect(env, items, request, signal) {
  const executor = await connect(env);
  const source = await fs.readFile(
    new URL('./review.py', import.meta.url),
    'utf8'
  );
  trace('review', env.id, items.length, 'discovered items');
  const result = await executor.run(
    ['python3', '-I', '-S', '-B', '-c', source],
    {
      input: JSON.stringify({
        ...request,
        env: env.id,
        container: env.kind === 'container',
        items,
      }),
      signal,
    }
  );
  if (result.code !== 0) {
    throw new Error(
      result.code === 127
        ? 'Python 3 unavailable in target environment'
        : result.aborted
          ? 'Interrupted. Rescan to verify remaining files.'
          : `Cannot verify POSIX paths, mounts or processes. ${result.stderr
              .trim()
              .split('\n')
              .at(-1)}`
    );
  }
  return JSON.parse(result.stdout);
}

function approvedRows(group) {
  return Object.fromEntries(
    group.rows
      .filter((r) => r.status === 'planned' && r.kind !== 'native')
      .map((r) => [r.members ? r.id : r.path, r.proof])
  );
}

// Broad prunes have no immutable membership. Only an exact Docker ID can be replayed.
async function nativeRow(item, group, request, previous, cleaner, env) {
  const tokens = [item.id, `rule:${item.rule}`, 'all'];
  const requested = tokens.some((t) => request.include.includes(t));
  const excluded = tokens.some((t) => request.exclude.includes(t));
  group.matches.push(...tokens.filter((t) => request.include.includes(t)));
  const row = {
    id: item.id,
    category: item.kind,
    kind: 'native',
    requested,
    excluded,
    allocated: item.bytes,
    proof: digest([group.chain, item.id, item.action]),
    action: item.action.type,
    status: excluded ? 'excluded' : requested ? 'skipped' : 'unselected',
  };
  if (
    !['docker-unused-image', 'docker-stopped-container'].includes(item.rule)
  ) {
    row.hold =
      'No immutable target list for this native operation. Review the ordinary clean action separately.';
  } else if (request.trim !== null || request.unused !== null) {
    row.hold = 'No individual file or last-use evidence';
  } else if (requested && !excluded) {
    if (
      previous &&
      !previous.rows.some(
        (r) =>
          r.id === row.id && r.status === 'planned' && r.proof === row.proof
      )
    ) {
      row.hold = 'Native identity or generation changed since preview';
      row.status = 'failed';
      return row;
    }
    const executor = await connect(env);
    const info = await new DockerCli(executor).info();
    if (!info?.ID || !item.id.includes(`daemon:${info.ID}:`)) {
      throw new Error('Docker daemon changed');
    }
    const entry = await cleaner.process(item);
    row.status = entry.status;
    row.hold = entry.reason;
    row.estimated = entry.freedEstimated;
    row.removedBytes = entry.freedBytes;
  }
  return row;
}

async function groupFor(env, originals, request, saved, options, cleaner) {
  const items = originals.map((i) => describe(i, options));
  const { signal } = options;
  const chain = env.chain ?? [];
  const group = { env: env.id, chain, items, rows: [], matches: [] };
  const previous = saved?.groups.find((g) => g.env === env.id);
  try {
    if (saved && (!previous || digest(previous.chain) !== digest(chain))) {
      throw new Error('Environment changed since preview');
    }
    const files = items.filter((i) => i.paths.length);
    if (files.length) {
      try {
        Object.assign(
          group,
          await inspect(
            env,
            files,
            { ...request, approved: previous ? approvedRows(previous) : null },
            signal
          )
        );
      } catch (error) {
        group.error = error.message;
        group.rows = unavailable(files, error.message);
      }
    }
    for (const item of originals.filter((i) => !i.paths.length)) {
      try {
        group.rows.push(
          await nativeRow(item, group, request, previous, cleaner, env)
        );
      } catch (error) {
        group.error = error.message;
        group.rows.push(
          ...unavailable([describe(item, options)], error.message)
        );
      }
    }
  } catch (error) {
    if (!group.rows.length) {
      group.rows = unavailable(items, error.message);
    }
    group.error = error.message;
  }
  return group;
}

function totals(groups) {
  const result = {
    requested: 0,
    eligible: 0,
    forced: 0,
    excluded: 0,
    skipped: 0,
    failed: 0,
    removed: 0,
    logicalBytes: 0,
    allocatedBytes: 0,
    removedBytes: 0,
  };
  for (const group of groups) {
    for (const row of group.rows) {
      const count = row.count ?? 1;
      if (row.requested) {
        result.requested += count;
      }
      if (['planned', 'removed', 'failed'].includes(row.status)) {
        result.eligible += count;
        result.forced += count;
        if (row.kind === 'file' || row.members) {
          result.logicalBytes += row.logical;
          result.allocatedBytes += row.allocated;
          if (row.status === 'removed') {
            result.removedBytes += row.allocated;
          }
        }
      }
      if (row.kind === 'native' && row.status === 'removed') {
        result.removedBytes += row.removedBytes;
      }
      if (['excluded', 'skipped', 'failed', 'removed'].includes(row.status)) {
        if (row.members && row.status === 'failed') {
          result.removed += row.removedCount ?? 0;
          result.removedBytes += row.removedBytes ?? 0;
          result.failed += count - (row.removedCount ?? 0);
        } else {
          result[row.status] += count;
        }
      }
    }
  }
  return result;
}

export async function review(report, options, scope, saved) {
  const resolved = resolveOptions({ ...options, dryRun: !saved });
  const cleaner = new Cleaner(report, resolved);
  const items = wantedItems(report, resolved);
  const groups = [];
  const providerRoots = report.items.filter(
    (i) => i.rule === 'formal-ai-cache'
  );
  const request = {
    ...scope,
    exclude: [...scope.exclude, ...resolved.exclude],
  };
  for (const env of report.environments) {
    const local = items.filter((i) => i.env === env.id);
    if (!local.length) {
      continue;
    }
    request.mounts = (report.docker?.bindMounts ?? [])
      .filter((m) => m.env === env.id)
      .map((m) => m.source);
    request.providerRoots = providerRoots
      .filter((i) => i.env === env.id)
      .flatMap((i) => i.paths);
    if (env.kind === 'host') {
      request.mounts.push(
        fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
      );
    }
    // An absolute path alone never designates a container namespace.
    request.include = scope.include.filter(
      (i) => env.kind === 'host' || !i.startsWith('/')
    );
    const group = await groupFor(env, local, request, saved, options, cleaner);
    groups.push(group);
    if (request.trim !== null) {
      request.trim = Math.max(0, request.trim - totals([group]).allocatedBytes);
    }
  }
  for (const old of saved?.groups ?? []) {
    if (!groups.some((g) => g.env === old.env)) {
      groups.push({
        ...old,
        rows: unavailable(
          old.items,
          'Environment or target no longer discovered'
        ),
        error: 'Scope unavailable',
      });
    }
  }
  const matched = new Set(groups.flatMap((g) => g.matches));
  return {
    schema,
    dryRun: !saved,
    scope,
    memberColumns: ['name', 'id', 'logicalBytes', 'allocatedBytes', 'proof'],
    coverage: report.coverage,
    sourceCoverage: report.sourceCoverage ?? saved?.coverage,
    ruleSummary: report.ruleSummary,
    stale: report.stale ?? [],
    notes: report.notes,
    groups,
    unmatched: scope.include.filter((i) => !matched.has(i)),
    totals: totals(groups),
    overrides: ['report-only', 'tier', 'age', 'scan-time policy blockers'],
    mandatory: [
      'reviewed identity',
      'ownership',
      'single link',
      'mount boundary',
      'activity',
      'protected state',
      'separate consent',
    ],
  };
}

async function choose(plan, io) {
  const choices = [];
  for (const group of plan.groups) {
    for (const row of group.rows) {
      choices.push(row);
      io.stderr(
        `[ ] ${choices.length} ${group.env} ${JSON.stringify(
          row.path ?? row.id
        )} ${row.prefix ?? ''} ${row.allocated} B ${row.hold ?? row.action}`
      );
    }
  }
  const answer = await io.ask(
    'Check item numbers (comma separated, blank cancels): '
  );
  if (!answer.trim()) {
    return [];
  }
  return answer.split(',').map((n) => {
    const choice = choices[Number(n) - 1];
    if (!choice) {
      throw new Error('Unknown selection');
    }
    io.stderr(`[x] ${JSON.stringify(choice.path ?? choice.id)}`);
    return choice.id;
  });
}

async function loadApproval(values) {
  if (!values['apply-plan']) {
    return null;
  }
  if (!values.yes || !values.approve || values['dry-run']) {
    throw new Error(
      'Applying requires --yes --approve DIGEST without --dry-run'
    );
  }
  const plan = JSON.parse(await fs.readFile(values['apply-plan'], 'utf8'));
  if (
    plan.schema !== schema ||
    digest(plan) !== values.approve ||
    !plan.scope.include.length
  ) {
    throw new Error('Missing selection or invalid reviewed plan digest');
  }
  if (values.include || values.omit || values.trim || values['unused-for']) {
    throw new Error('Selection is bound to the saved plan');
  }
  return plan;
}

function failed(group) {
  const c = group.checks;
  return (
    group.error ||
    c?.servicesUnchanged === false ||
    c?.protectedChanged?.length ||
    c?.remaining?.length ||
    c?.visibilityLimited
  );
}

export async function reviewCommand(cli, options, values) {
  if (options.tier === 'aggressive') {
    throw new Error('Aggressive cleanup is available only in emergency mode');
  }
  const saved = await loadApproval(values);
  if (values.yes && !saved && !values['dry-run']) {
    throw new Error(
      '--yes cannot authorize force. Save a plan and use --apply-plan FILE --approve DIGEST --yes'
    );
  }
  const scope = saved?.scope ?? selection(values);
  if (!saved && scope.include.length === 0 && values['save-plan']) {
    throw new Error('Use --include to save an explicit selection');
  }
  const original =
    values.from || values.report ? await cli.loadReport(options, values) : null;
  const report = await cli.api.scan({
    ...options,
    minSize: 0,
    cacheDir: false,
  });
  if (report.aborted) {
    return cli.printScan(report, options, values);
  }
  if (saved) {
    const ids = new Set(saved.groups.flatMap((g) => g.items.map((i) => i.id)));
    report.items = report.items.filter((i) => ids.has(i.id));
  }
  if (original) {
    const ids = new Set(original.items.map((i) => i.id));
    report.items = report.items.filter((i) => ids.has(i.id));
    report.sourceCoverage = original.coverage;
    const freshIds = new Set(report.items.map((i) => i.id));
    report.stale = original.items
      .filter((i) => !freshIds.has(i.id))
      .map((i) => ({
        id: i.id,
        reason: 'no longer discovered during fresh scan',
      }));
  }
  const audit = startAudit('review');
  async function apply(approved) {
    audit.reviewDigest = digest(approved);
    audit.scope = scope;
    audit.incomplete = true;
    await writeAudit(audit, { ...options, inProgress: true });
    return review(report, options, scope, approved);
  }
  let plan = saved ? await apply(saved) : await review(report, options, scope);
  if (
    !saved &&
    cli.io.interactive &&
    !values['dry-run'] &&
    !values['save-plan']
  ) {
    if (!scope.include.length) {
      scope.include = await choose(plan, cli.io);
      if (!scope.include.length) {
        return 0;
      }
      plan = await review(report, options, scope);
    }
    cli.print(values, plan);
    if (
      !/^y(es)?$/i.test(
        await cli.io.ask('Delete only the planned targets shown above? [y/N] ')
      )
    ) {
      return 0;
    }
    plan = await apply(plan);
  } else if (!saved) {
    if (values['save-plan']) {
      await fs.writeFile(values['save-plan'], JSON.stringify(plan), {
        flag: 'wx',
        mode: 0o600,
      });
    }
    cli.io.stderr(`Review digest ${digest(plan)}`);
  }
  cli.print(values, plan);
  await writeAudit(
    {
      ...audit,
      dryRun: plan.dryRun,
      incomplete: plan.groups.some((g) => Boolean(g.error)),
      plan,
    },
    options
  );
  return plan.totals.failed || plan.groups.some(failed) || plan.unmatched.length
    ? 1
    : 0;
}
