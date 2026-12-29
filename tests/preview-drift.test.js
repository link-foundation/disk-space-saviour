import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'test-anywhere';
import { itUnless, noPosixShell, sandboxed } from './helpers/skip.js';

const job = readFileSync('.github/workflows/example-app.yml', 'utf8')
  .replaceAll('\r\n', '\n')
  .split('\n  preview-regen:')[1]
  .split('\n  pipeline-status:')[0];
function runStep(name, cwd, env = {}) {
  const run = job
    .split('      - name: ' + name + '\n')[1]
    .split('        run: |\n')[1]
    .split(/\n(?= {6}\S)/)[0];
  const shell = job.includes('defaults:\n      run:\n        shell: bash')
    ? 'bash'
    : 'sh';
  return spawnSync(shell, ['-ec', run], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

describe('preview container', () => {
  it('trusts only this workspace and verifies the credential helper before committing', () => {
    expect(job).toContain(
      'git config --global --add safe.directory "$GITHUB_WORKSPACE"'
    );
    expect(job).toContain('bash scripts/check-preview-tools.sh');
    expect(job).not.toContain(
      'git add docs/screenshots/example-app/*.png || true'
    );
  });
  itUnless(sandboxed, noPosixShell)(
    'detects generated PNGs, ignores unrelated files and propagates Git failures',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'preview-'));
      try {
        const output = join(dir, 'result');
        const drift = () =>
          runStep('Detect drift', dir, { GITHUB_OUTPUT: output });
        expect(drift().status).not.toBe(0);
        expect(spawnSync('git', ['init', '-q'], { cwd: dir }).status).toBe(0);
        writeFileSync(output, '');
        expect(drift().status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('drift=false\n');
        mkdirSync(join(dir, 'docs/screenshots/example-app'), {
          recursive: true,
        });
        writeFileSync(
          join(dir, 'docs/screenshots/example-app/new.png'),
          'image'
        );
        expect(drift().status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('drift=false\ndrift=true\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
  itUnless(sandboxed, noPosixShell)(
    'never claims a failed regeneration or write succeeded',
    () => {
      for (const env of [
        { REGENERATE: 'failure' },
        { REGENERATE: 'success', DRIFT_OUTCOME: 'failure' },
        {
          REGENERATE: 'success',
          DRIFT_OUTCOME: 'success',
          DRIFT: 'true',
          COMMIT: 'failure',
        },
      ]) {
        const result = runStep('Summarize regeneration result', '.', env);
        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain('::notice::');
      }
    }
  );
});
