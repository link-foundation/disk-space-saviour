import { consentFlag } from './items.js';

// Keep non-actions out of the executable plan, but account for every observation.
export function decisions(report, selected = report.items, entries = []) {
  const wanted = new Set(selected.map((i) => i.id));
  const results = new Map(entries.map((e) => [e.id, e]));
  const rules = new Map();
  const skipped = [];
  function row(rule) {
    if (!rules.has(rule)) {
      rules.set(rule, {
        rule,
        selected: 0,
        selectedBytes: 0,
        filtered: 0,
        filteredBytes: 0,
        blocked: 0,
        blockedBytes: 0,
        unknown: 0,
        unknownBytes: 0,
        consentBytes: 0,
        verifiedBytes: 0,
        next: 'Preview with clean --dry-run',
      });
    }
    return rules.get(rule);
  }
  for (const env of report.environments ?? []) {
    for (const [rule, small] of Object.entries(
      env.scope?.belowThreshold ?? {}
    )) {
      const r = row(rule);
      r.filtered += small.count;
      r.filteredBytes += small.bytes;
      r.next = 'Scan with --min-size 0 to include smaller results';
    }
  }
  for (const item of report.items) {
    const r = row(item.rule);
    const entry = results.get(item.id);
    const included = wanted.has(item.id);
    const key = included ? 'selected' : 'filtered';
    r[key]++;
    r[`${key}Bytes`] += item.bytes;
    if (item.sizeUnknown) {
      r.unknown++;
      r.unknownBytes += item.totalBytes ?? 0;
    }
    const blockers = [...(item.blockers ?? [])];
    if (!entry && item.kept && item.blockers.length) {
      for (const kept of item.kept) {
        blockers.push(`${kept.path} (${kept.reason})`);
      }
    }
    if (item.action?.type === 'none' && !blockers.length) {
      blockers.push(item.reason || 'report only');
    }
    if (entry?.status === 'skipped' || entry?.status === 'failed') {
      blockers.push(entry.reason || entry.status);
    }
    if (blockers.length) {
      r.blocked++;
      r.blockedBytes += item.bytes;
    } else if (item.requiresConfirmation) {
      r.consentBytes += item.bytes;
    }
    if (entry?.status === 'removed' && !entry.freedEstimated) {
      r.verifiedBytes += entry.freedBytes;
    }
    if (
      !included ||
      entry?.status === 'removed' ||
      entry?.status === 'planned'
    ) {
      continue;
    }
    const next = item.sizeUnknown
      ? 'Retry with readable writable layer and mount inventory'
      : item.rule === 'formal-ai-cache'
        ? 'Inspect with clean --force --only formal-ai-cache --dry-run'
        : blockers.length
          ? 'Review blockers and rescan with --fresh'
          : item.requiresConfirmation
            ? `Review ${consentFlag(item)}`
            : 'Check tier and overlapping selections';
    if (blockers.length || item.requiresConfirmation || report.auditMode) {
      r.next = next;
      skipped.push({
        id: item.id,
        rule: item.rule,
        bytes: item.bytes,
        reasons: blockers.length
          ? blockers
          : [
              item.requiresConfirmation
                ? 'explicit approval required'
                : 'outside tier or covered by another selection',
            ],
        next,
      });
    }
  }
  if (
    report.notes?.some((note) =>
      note.includes('Homebrew cleanup estimate unavailable')
    )
  ) {
    const r = row('homebrew');
    r.unknown++;
    r.next = 'Offline estimate unavailable. Review locally with Homebrew.';
  }
  return { rules: [...rules.values()], skipped };
}
