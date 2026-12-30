/** Completion describes the scanner loop. Coverage describes its observations. */
function counts(values) {
  const result = {};
  for (const value of values.filter(Boolean)) {
    result[value] = (result[value] ?? 0) + 1;
  }
  return result;
}

export function scanCoverageSummary({
  environments = [],
  errors = [],
  docker,
  items = [],
}) {
  const { rules, problems, skippedPrivate, limited } = accessLimits(
    environments,
    errors
  );
  const unmeasured = items.filter((i) => i.sizeUnknown).length;
  for (const entry of docker?.containers ?? []) {
    const status = entry.daemonProbe?.status;
    if (status === 'missing-cli' || entry.skipReason === 'depth-limit') {
      limited.push({
        env: entry.env ?? entry.name,
        reasons: [
          status === 'missing-cli'
            ? 'missing Docker CLI for nested discovery'
            : entry.note,
        ],
      });
    }
  }
  const skippedContainers = docker?.skipped ?? 0;
  return {
    partial: Boolean(
      problems.length ||
      limited.length ||
      skippedPrivate ||
      unmeasured ||
      skippedContainers
    ),
    byCode: counts(problems.map((e) => e.code)),
    byCategory: counts(problems.map((e) => e.category ?? e.scanner)),
    rules: [...rules].sort(),
    skippedPrivate,
    skippedContainers,
    unmeasured,
    limited,
    retry: retryAdvice(problems, skippedPrivate),
  };
}

function environmentLimits(env) {
  const reasons = [];
  if (env.scanStatus && env.scanStatus !== 'complete') {
    reasons.push(env.scanStatus);
  }
  if (env.scope?.systemAccess === 'non-root') {
    reasons.push('non-root system scope');
  }
  if (env.unreadableProcesses?.count) {
    reasons.push('unreadable processes');
  }
  if (env.layerReason) {
    reasons.push(env.layerReason);
  }
  for (const root of env.scope?.roots ?? []) {
    if (['inaccessible', 'partial', 'failed'].includes(root.status)) {
      reasons.push(`${root.status} root ${root.path}`);
    }
  }
  return reasons;
}

function retryAdvice(problems, skippedPrivate) {
  const advice = [];
  if (skippedPrivate || problems.some((e) => e.code === 'EACCES')) {
    advice.push('Retry as the owner only if access is needed.');
  }
  if (problems.some((e) => e.code === 'EPERM')) {
    advice.push(
      'OS protection can persist even with Full Disk Access. Retry only if access changes.'
    );
  }
  if (problems.some((e) => e.scanner === 'docker')) {
    advice.push('Check container state and Docker access before retrying.');
  }
  return advice;
}

export function coverageLines(coverage) {
  if (!coverage?.partial) {
    return [];
  }
  const codes = Object.entries(coverage.byCode).map(
    ([code, n]) => `${code} ${n}`
  );
  const categories = Object.entries(coverage.byCategory).map(
    ([category, n]) => `${category} ${n}`
  );
  const lines = [
    'Partial coverage. Unobserved storage is unknown and excluded from the safe estimate.',
    [
      ...categories,
      ...codes,
      `private directories skipped ${coverage.skippedPrivate}`,
      `containers skipped ${coverage.skippedContainers}`,
      `unmeasured items ${coverage.unmeasured}`,
    ].join(', '),
  ];
  if (coverage.rules.length) {
    lines.push(`Affected rules include ${coverage.rules.join(', ')}`);
  }
  for (const entry of coverage.limited) {
    lines.push(`${entry.env} — ${entry.reasons.join(', ')}`);
  }
  return [...lines, ...coverage.retry];
}

function accessLimits(environments, errors) {
  const limited = [];
  const rules = new Set();
  let skippedPrivate = 0;
  const ignored = [];
  for (const env of environments) {
    const access = env.scope?.access;
    skippedPrivate += access?.skippedPrivate ?? 0;
    for (const rule of access?.rules ?? []) {
      rules.add(rule);
    }
    ignored.push(...(access?.ignored ?? []));
    const reasons = environmentLimits(env);
    if (reasons.length) {
      limited.push({ env: env.id, reasons });
    }
  }
  const problems = [...errors, ...ignored];
  for (const error of problems) {
    for (const rule of error.rules ?? []) {
      rules.add(rule);
    }
    if (error.rule) {
      rules.add(error.rule);
    }
  }
  return { rules, problems, skippedPrivate, limited };
}
