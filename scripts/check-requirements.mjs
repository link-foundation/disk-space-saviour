#!/usr/bin/env bun
/**
 * check-requirements.mjs
 *
 * The requirements-audit CI gate. Every requirement discovered in the
 * disk-space-saviour history is recorded in docs/REQUIREMENTS.md with an
 * honest delivery status. This gate fails the build when any requirement is
 * anything other than `delivered`, or when the audited set is incomplete --
 * so a planned, deferred, or dropped requirement turns CI red until it is
 * delivered or the audit is honestly re-scoped (which updates EXPECTED).
 *
 * The gate is strict-anchored: it reads the `- Status:` line inside every
 * `### REQ-` block. A block with no status line, a status that is not
 * `delivered`, or a block count that differs from the pinned audited set is
 * a violation.
 *
 * Usage:
 *   bun scripts/check-requirements.mjs           # run the gate
 *   bun scripts/check-requirements.mjs --list    # print id<TAB>issue<TAB>status
 *
 * Exit codes:
 *   0 = every requirement delivered and the set is complete
 *   1 = at least one requirement violated
 *   2 = the gate could not run (run outside the repository root)
 */

import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const DOC = 'docs/REQUIREMENTS.md';
// The number of requirements the audit discovered across the repository
// history (issues #1-#82). Pinned so a deleted or added requirement is a
// visible change: re-scoping the audit is a deliberate act that updates this.
const EXPECTED = 54;

function fail(message) {
  process.stderr.write(`::error file=${DOC}::${message}\n`);
}

// Resolve the repository root so the gate behaves the same wherever it is
// invoked from. Returns null when run outside a git repository.
function repoRoot() {
  try {
    return execSync('git rev-parse --show-toplevel', {
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

// Split the document into requirement blocks: each `### REQ-` heading starts
// one, and the first `- Status:` line inside it is that block's status.
function parseBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split('\n')) {
    if (/^### REQ-/.test(line)) {
      if (current) {
        blocks.push(current);
      }
      current = { heading: line, status: null };
    } else if (current && current.status === null) {
      const m = /^- Status: (.*)$/.exec(line);
      if (m) {
        current.status = m[1].trim();
      }
    }
  }
  if (current) {
    blocks.push(current);
  }
  return blocks;
}

// A human-readable label for a block: its REQ id and issue number when the
// heading matches, otherwise the raw heading.
function blockLabel(block) {
  const m = /^### (REQ-\d+) · Issue #(\d+)/.exec(block.heading);
  return m ? `${m[1]} (issue #${m[2]})` : block.heading;
}

// Collect every violation: a wrong block count, a missing status line, or a
// status that is not `delivered`.
function collectViolations(blocks) {
  const violations = [];
  if (blocks.length !== EXPECTED) {
    violations.push(
      `audited requirement count is ${blocks.length}, expected ${EXPECTED} ` +
        '(a requirement was deleted or added without re-scoping the audit)'
    );
  }
  for (const block of blocks) {
    if (block.status === null) {
      violations.push(`${blockLabel(block)} has no "- Status:" line`);
    } else if (block.status !== 'delivered') {
      violations.push(
        `${blockLabel(block)} is "${block.status}", not "delivered"`
      );
    }
  }
  return violations;
}

// Print the id<TAB>issue<TAB>status table for tests and reviewers.
function listBlocks(blocks) {
  for (const block of blocks) {
    const m = /^### (REQ-\d+) · Issue #(\d+)/.exec(block.heading);
    const id = m ? m[1] : '?';
    const issue = m ? `#${m[2]}` : '?';
    process.stdout.write(`${id}\t${issue}\t${block.status ?? '(none)'}\n`);
  }
}

function main(argv) {
  const root = repoRoot();
  if (!root) {
    fail('not inside a git repository');
    return 2;
  }
  process.chdir(root);

  let text;
  try {
    text = readFileSync(DOC, 'utf8');
  } catch {
    fail(`required document ${DOC} is missing`);
    return 1;
  }

  const blocks = parseBlocks(text);

  if (argv.includes('--list')) {
    listBlocks(blocks);
    return 0;
  }

  const violations = collectViolations(blocks);
  if (violations.length > 0) {
    process.stdout.write(`${violations.length} requirement violation(s):\n`);
    for (const v of violations) {
      process.stdout.write(`  ${v}\n`);
      fail(v);
    }
    return 1;
  }

  process.stdout.write(
    `All ${EXPECTED} audited requirements are delivered (docs/REQUIREMENTS.md checked).\n`
  );
  return 0;
}

process.exit(main(process.argv.slice(2)));
