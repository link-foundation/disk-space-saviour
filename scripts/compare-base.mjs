import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { githubApi } from './github-api.mjs';

const isCommit = (sha) =>
  typeof sha === 'string' && /^(?!0+$)[a-f0-9]{40}$/.test(sha);

function ancestorOf(sha, head) {
  return (
    spawnSync('git', ['merge-base', '--is-ancestor', sha, head]).status === 0
  );
}

// A failed push followed by documentation alone must still run the code checks.
// Only widen the event range, even on a rerun after a newer successful push.
export async function compareBase({
  before,
  workflow,
  repo,
  api,
  isAncestor = ancestorOf,
}) {
  if (!isCommit(before)) {
    return before;
  }
  try {
    const runs = `/repos/${repo}/actions/workflows/${workflow}/runs?branch=main&event=push&status=success`;
    // The filtered workflow runs API returns at most 1,000 results.
    for (let page = 1; page <= 10; page++) {
      const { workflow_runs: results } = await api(
        'GET',
        `${runs}&per_page=100&page=${page}`
      );
      for (const { head_sha: sha } of results) {
        if (isCommit(sha) && (sha === before || isAncestor(sha, before))) {
          return sha;
        }
      }
      if (results.length < 100) {
        break;
      }
    }
  } catch {
    console.log('Workflow history unavailable. Keeping the full push range.');
  }
  return before;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const before = process.env.GITHUB_BEFORE_SHA;
  const base = await compareBase({
    before,
    workflow: process.argv[2],
    repo: process.env.GITHUB_REPOSITORY,
    api: githubApi({
      token: process.env.GITHUB_TOKEN,
      apiUrl: process.env.GITHUB_API_URL,
    }),
  });
  console.log(`Push base ${before}, comparison base ${base}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `compare-base=${base}\n`);
}
