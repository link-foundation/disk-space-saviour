import { describe, expect, it } from 'test-anywhere';
import { readFileSync } from 'node:fs';
import { compareBase } from '../scripts/compare-base.mjs';

const before = 'b'.repeat(40);
const ancestor = 'a'.repeat(40);
const unrelated = 'd'.repeat(40);
const options = {
  before,
  repo: 'owner/repo',
  workflow: 'release.yml',
  isAncestor: (sha, head) => sha === ancestor && head === before,
};

describe('push comparison base', () => {
  it('includes a failed push in the next comparison and skips unrelated results', async () => {
    const paths = [];
    const selected = await compareBase({
      ...options,
      api: async (method, path) => {
        paths.push([method, path]);
        return {
          workflow_runs:
            paths.length === 1
              ? Array(100).fill({ head_sha: unrelated })
              : [{ head_sha: ancestor }],
        };
      },
    });
    expect(selected).toBe(ancestor);
    expect(paths.length).toBe(2);
    expect(paths[1][1]).toContain(
      'release.yml/runs?branch=main&event=push&status=success&per_page=100&page=2'
    );
  });

  it('keeps a successful event base and never shortens the event range', async () => {
    for (const api of [
      async () => ({
        workflow_runs: [{ head_sha: before }, { head_sha: ancestor }],
      }),
      async () => ({
        workflow_runs: [{ head_sha: [before] }, { head_sha: unrelated }],
      }),
      async () => {
        throw new Error('unavailable');
      },
    ]) {
      expect(await compareBase({ ...options, api })).toBe(before);
    }
  });

  it('uses each workflow’s own successful push for detection, lint and dependency comparisons', () => {
    const read = (name) =>
      readFileSync(`.github/workflows/${name}.yml`, 'utf8');
    for (const name of ['release', 'security']) {
      expect(read(name)).toContain(`node scripts/compare-base.mjs ${name}.yml`);
      expect(read(name)).toContain('steps.base.outputs.compare-base');
    }
    expect(read('release')).toContain(
      'needs.detect-changes.outputs.compare-base'
    );
  });
});
