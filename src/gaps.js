import { evidenceLimit } from './baseline.js';
/**
 * Unrecognised disk usage (#74): the directories and files a volume holds
 * that no scan rule recognises, so `dss scan` never mentions them.
 *
 * `dss usage` already walks every root and annotates each directory with
 * what the latest scan found inside it. A gap is a directory or file whose
 * annotation has no rule -- space dss cannot classify. Gaps are collected
 * outermost-first (a gap never descends into another gap), classified by
 * path markers into installed software, user data, system scope or unknown,
 * and rendered as a stable machine schema that the CLI prints in Links
 * Notation (or JSON with `--json`).
 *
 * Issue reporting is opt-in: `--create-issue` posts a redacted summary to
 * the dss repository after deduplicating against existing issues. Nothing is
 * posted without that explicit flag, and `--dry-run` previews instead.
 */

import os from 'node:os';
import path from 'node:path';

import { isWithin } from './paths.js';
import { formatBytes } from './units.js';

const MiB = 1024 * 1024;

/** Default gap threshold: directories and files at least this large. */
export const DEFAULT_GAP_THRESHOLD = 100 * MiB;

/**
 * Path markers that identify an obvious cause of unrecognised usage, most
 * specific first. The first match wins, so installed software is recognised
 * before generic user data and system scope.
 */
const GAP_MARKERS = [
  {
    kind: 'installed-software',
    marker: 'jetbrains-toolbox',
    test: (p) =>
      /(^|\/)\.local\/share\/JetBrains(\/|$)/.test(p) ||
      /(^|\/)JetBrains\/Toolbox(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'steam',
    test: (p) =>
      /(^|\/)\.local\/share\/Steam(\/|$)/.test(p) ||
      /(^|\/)\.steam(\/|$)/.test(p) ||
      /(^|\/)usr\/games\/steam(\/|$)/.test(p) ||
      /(^|\/)Steam(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'python-site-packages',
    test: (p) =>
      /(^|\/)python[\d.]*\/site-packages(\/|$)/.test(p) ||
      /(^|\/)site-packages(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'rustup',
    test: (p) =>
      /(^|\/)\.rustup(\/|$)/.test(p) || /(^|\/)snap\/rustup(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'snap',
    test: (p) => /(^|\/)snap(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'homebrew',
    test: (p) => /(^|\/)(homebrew|linuxbrew|Cellar)(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'flatpak',
    test: (p) => /(^|\/)\.flatpak(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'pipx',
    test: (p) => /(^|\/)(\.local\/share\/)?pipx(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'cargo',
    test: (p) => /(^|\/)\.cargo(\/|$)/.test(p),
  },
  {
    kind: 'installed-software',
    marker: 'npm-global',
    test: (p) => /(^|\/)(lib\/)?node_modules(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'documents',
    test: (p) => /(^|\/)Documents(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'downloads',
    test: (p) => /(^|\/)Downloads(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'pictures',
    test: (p) => /(^|\/)(Pictures|Images)(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'videos',
    test: (p) => /(^|\/)(Videos|Movies)(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'music',
    test: (p) => /(^|\/)Music(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'browser-profile',
    test: (p) =>
      /(^|\/)\.mozilla(\/|$)/.test(p) ||
      /(^|\/)\.config\/(google-chrome|BraveSoftware|MicrosoftEdge|chromium)(\/|$)/.test(
        p
      ) ||
      /(^|\/)\.var\/app\/com\.valvesoftware\.Steam(\/|$)/.test(p),
  },
  {
    kind: 'user-data',
    marker: 'app-data',
    test: (p) => /(^|\/)\.local\/(share|lib)(\/|$)/.test(p),
  },
  {
    kind: 'system',
    marker: 'var',
    test: (p) => /(^|\/)var(\/|$)/.test(p),
  },
  {
    kind: 'system',
    marker: 'usr',
    test: (p) => /(^|\/)usr(\/|$)/.test(p),
  },
  {
    kind: 'system',
    marker: 'etc',
    test: (p) => /(^|\/)etc(\/|$)/.test(p),
  },
  {
    kind: 'system',
    marker: 'boot',
    test: (p) => /(^|\/)(boot|lib|lib64)(\/|$)/.test(p),
  },
  {
    kind: 'system',
    marker: 'system-volume',
    test: (p) => p.startsWith('/System/') || p.startsWith('/private/'),
  },
];

/**
 * Classify a path into an obvious cause. The first matching marker wins;
 * anything else is `unknown`. Windows separators are normalised so the
 * markers match on every platform.
 * @param {string} target
 * @returns {{kind: string, marker: string|null}}
 */
export function classifyGap(target) {
  const normalized = target.replaceAll('\\', '/');
  for (const rule of GAP_MARKERS) {
    if (rule.test(normalized)) {
      return { kind: rule.kind, marker: rule.marker };
    }
  }
  return { kind: 'unknown', marker: null };
}

/**
 * Whether a tree node holds usage no scan rule recognises: no rule covers
 * the node itself and no rule item lies inside it. A directory that merely
 * contains some covered items is descended into instead, so real gaps
 * inside a mostly-covered home are not swallowed by the parent.
 */
function isUncovered(node) {
  const dss = node.dss ?? {};
  return (
    dss.rule === null &&
    !dss.hasItems &&
    (dss.freeable ?? 0) === 0 &&
    (dss.blockedBytes ?? 0) === 0
  );
}

/**
 * Collect uncovered directories outermost-first. A gap never descends into
 * another gap, so nested uncovered directories are reported once, at the
 * top.
 */
function collectDirectories(node, threshold, gaps) {
  if (node.dss?.rule) {
    return;
  }
  if (isUncovered(node) && node.bytes >= threshold) {
    gaps.push({ path: node.path, bytes: node.bytes, source: 'directory' });
    return;
  }
  for (const child of node.children ?? []) {
    collectDirectories(child, threshold, gaps);
  }
}

/**
 * Gaps from a `dss usage` report: uncovered directories and largest files
 * above `threshold`, classified and sorted by size.
 * @param {object} usageReport a report from `usage()`
 * @param {{threshold?: number}} [options]
 * @returns {Array<{path: string, bytes: number, source: string, kind: string, marker: string|null}>}
 */
export function collectGaps(usageReport, options = {}) {
  const threshold = options.threshold ?? DEFAULT_GAP_THRESHOLD;
  const gaps = [];
  for (const rootReport of usageReport.roots ?? []) {
    for (const child of rootReport.tree?.children ?? []) {
      collectDirectories(child, threshold, gaps);
    }
    const directories = gaps.map((gap) => gap.path);
    for (const file of rootReport.files ?? []) {
      if (file.dss?.rule !== null || file.bytes < threshold) {
        continue;
      }
      const insideGap = directories.some((dir) =>
        isWithin(file.path, dir, path.posix)
      );
      if (!insideGap) {
        gaps.push({ path: file.path, bytes: file.bytes, source: 'file' });
      }
    }
  }
  for (const gap of gaps) {
    const { kind, marker } = classifyGap(gap.path);
    gap.kind = kind;
    gap.marker = marker;
  }
  return gaps.sort((a, b) => b.bytes - a.bytes);
}

/**
 * Totals per kind for a gap report.
 * @param {Array<object>} gaps
 */
function totalsByKind(gaps) {
  const byKind = {};
  for (const gap of gaps) {
    const entry = (byKind[gap.kind] ??= { count: 0, bytes: 0 });
    entry.count += 1;
    entry.bytes += gap.bytes;
  }
  return byKind;
}

/**
 * A stable gap report from a `dss usage` report.
 * @param {object} usageReport a report from `usage()`
 * @param {{threshold?: number, identity?: object}} [options]
 * @returns {object} schema `disk-space-saviour/gaps/1`
 */
export function buildGapReport(usageReport, options = {}) {
  const threshold = options.threshold ?? DEFAULT_GAP_THRESHOLD;
  const gaps = [];
  const unverified = [];
  for (const gap of collectGaps(usageReport, { threshold })) {
    const reason = evidenceLimit(
      usageReport.scan,
      gap.path,
      threshold,
      usageReport.roots
    );
    if (reason) {
      unverified.push({ ...gap, kind: 'unverified', reason });
    } else {
      gaps.push(gap);
    }
  }
  return {
    schema: 'disk-space-saviour/gaps/1',
    createdAt: usageReport.createdAt ?? new Date().toISOString(),
    platform: usageReport.platform ?? process.platform,
    threshold,
    scan: usageReport.scan ?? null,
    roots: (usageReport.roots ?? []).map((root) => ({
      root: root.root,
      path: root.path,
      bytes: root.bytes,
    })),
    gaps,
    unverified,
    unverifiedBytes: unverified.reduce((sum, gap) => sum + gap.bytes, 0),
    totals: {
      count: gaps.length,
      bytes: gaps.reduce((sum, gap) => sum + gap.bytes, 0),
      byKind: totalsByKind(gaps),
    },
  };
}

/**
 * The identity used to redact a path before posting it publicly.
 * @returns {{home: string, user: string, host: string}}
 */
export function hostIdentity() {
  let user;
  try {
    user = os.userInfo().username ?? '';
  } catch {
    user = '';
  }
  return {
    home: os.homedir?.() ?? '',
    user,
    host: os.hostname?.() ?? '',
  };
}

/**
 * Escape a string for use inside a RegExp.
 * @param {string} value
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replace `value` only when it appears as a whole path segment, so a short
 * user name never corrupts the longer words around it. Both `/` and `\`
 * separators are handled.
 * @param {string} target
 * @param {string} value
 * @param {string} replacement
 */
function replaceSegment(target, value, replacement) {
  if (!value) {
    return target;
  }
  const pattern = new RegExp(
    `([/\\\\])${escapeRegExp(value)}(?=[/\\\\]|$)`,
    'g'
  );
  return target.replace(pattern, `$1${replacement}`);
}

/**
 * Replace the home directory, user name and host name so a public issue
 * never leaks them. The home is replaced first (it contains the user name);
 * user and host are replaced only as whole path segments.
 * @param {string} target
 * @param {{home?: string, user?: string, host?: string}} identity
 */
export function redactPath(target, identity = {}) {
  let redacted = target;
  if (identity.home) {
    const escaped = escapeRegExp(identity.home);
    // Home as the path prefix: `/home/u/.rustup` becomes `~/.rustup`.
    redacted = redacted.replace(
      new RegExp(`^${escaped}(?=[/\\\\]|$)`, 'g'),
      '~'
    );
    // Home appearing deeper in a path keeps one leading separator.
    redacted = redacted.replace(
      new RegExp(`([/\\\\])${escaped}(?=[/\\\\]|$)`, 'g'),
      '$1~'
    );
  }
  redacted = replaceSegment(redacted, identity.user, '<user>');
  redacted = replaceSegment(redacted, identity.host, '<host>');
  return redacted;
}

/**
 * A deduplication signature for a gap report: the largest gap's marker, or
 * its kind when the marker is unknown. Used to search existing issues.
 * @param {object} gapReport
 * @returns {string}
 */
export function gapSignature(gapReport) {
  const [top] = gapReport.gaps ?? [];
  if (!top) {
    return 'unrecognised-disk-usage';
  }
  return top.marker ?? top.kind ?? 'unrecognised-disk-usage';
}

/**
 * The title of the issue a gap report would open.
 * @param {object} gapReport
 */
export function issueTitle(gapReport) {
  const [top] = gapReport.gaps ?? [];
  const label = top ? (top.marker ?? top.kind) : 'unrecognised usage';
  const size = top
    ? formatBytes(top.bytes)
    : formatBytes(gapReport.totals.bytes);
  return `Unrecognised disk usage: ${label} (${size})`;
}

/**
 * The redacted markdown body of the issue a gap report would open.
 * @param {object} gapReport
 * @param {{version?: string, platform?: string, identity?: object}} meta
 */
export function issueBody(gapReport, meta = {}) {
  const identity = meta.identity ?? {};
  const version = meta.version ?? 'unknown';
  const platform = meta.platform ?? gapReport.platform ?? 'unknown';
  const lines = [
    '`dss gaps` found disk usage outside the recorded rules in the observed scope.',
    Number.isFinite(gapReport.scan?.ageMs)
      ? `- Baseline age in seconds: ${Math.round(gapReport.scan.ageMs / 1000)}`
      : '- Baseline age unknown',
    '',
    `- dss version: ${version}`,
    `- platform: ${platform}`,
    `- threshold: ${formatBytes(gapReport.threshold)}`,
    `- gaps: ${gapReport.totals.count} totalling ${formatBytes(gapReport.totals.bytes)}`,
    '',
    '### Largest gaps',
    '',
    '| Size | Kind | Marker | Path |',
    '| --- | --- | --- | --- |',
  ];
  for (const gap of (gapReport.gaps ?? []).slice(0, 15)) {
    lines.push(
      `| ${formatBytes(gap.bytes)} | ${gap.kind} | ${gap.marker ?? '—'} | ${redactPath(gap.path, identity)} |`
    );
  }
  lines.push(
    '',
    '### Totals by kind',
    '',
    '```',
    JSON.stringify(gapReport.totals.byKind, null, 2),
    '```',
    '',
    '_Paths are redacted (home, user and host removed). Generated by `dss gaps --create-issue`._'
  );
  return lines.join('\n');
}
