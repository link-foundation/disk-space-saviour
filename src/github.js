/**
 * Opt-in issue reporting for unrecognised disk usage (#74), through the
 * GitHub CLI (`gh`). Nothing is posted unless the caller explicitly asks;
 * this module only runs `gh` and parses its output, so tests inject a fake
 * executor and never touch the network.
 */

/** The repository gap issues are filed against. */
export const GAPS_REPO = 'link-foundation/disk-space-saviour';

/**
 * Whether `gh` is installed and runnable.
 * @param {{run: (argv: string[], options?: object) => Promise<object}} executor
 */
export async function ghAvailable(executor) {
  const result = await executor.run(['gh', '--version'], { timeoutMs: 10000 });
  return result.code === 0;
}

/**
 * Search existing issues by a query, newest first.
 * @param {{run: (argv: string[], options?: object) => Promise<object}} executor
 * @param {string} repo
 * @param {string} query
 * @returns {Promise<{ok: boolean, issues: Array<{number: number, title: string, url: string}>, error: string|null}>}
 */
export async function searchIssues(executor, repo, query) {
  const result = await executor.run(
    [
      'gh',
      'issue',
      'list',
      '--repo',
      repo,
      '--search',
      query,
      '--state',
      'open',
      '--json',
      'number,title,url',
      '--limit',
      '10',
    ],
    { timeoutMs: 30000 }
  );
  if (result.code !== 0) {
    return {
      ok: false,
      issues: [],
      error: result.stderr.trim() || 'gh failed',
    };
  }
  let issues = [];
  try {
    issues = JSON.parse(result.stdout);
  } catch {
    issues = [];
  }
  return { ok: true, issues, error: null };
}

/**
 * Create an issue and return its URL.
 * @param {{run: (argv: string[], options?: object) => Promise<object}} executor
 * @param {string} repo
 * @param {{title: string, body: string}} issue
 * @returns {Promise<{ok: boolean, url: string|null, error: string|null}>}
 */
export async function createIssue(executor, repo, issue) {
  const result = await executor.run(
    [
      'gh',
      'issue',
      'create',
      '--repo',
      repo,
      '--title',
      issue.title,
      '--body',
      issue.body,
    ],
    { timeoutMs: 30000 }
  );
  if (result.code !== 0) {
    return { ok: false, url: null, error: result.stderr.trim() || 'gh failed' };
  }
  return { ok: true, url: result.stdout.trim(), error: null };
}
