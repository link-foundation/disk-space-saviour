import { describe, expect, it } from 'test-anywhere';
import { rejects } from 'node:assert/strict';
import { signalExecutor, environmentScope } from '../src/env/scope.js';
import { scan, SCANNERS } from '../src/scan.js';
import { makeItem } from '../src/items.js';
import { itUnless, sandboxed } from './helpers/skip.js';
import {
  fixtureEnv,
  tempRoot,
  removeRoot,
  scanInput,
} from './helpers/fixtures.js';

const timedOut = () => ({ code: 124, error: new Error('timed out') });

describe('scan deadline enforcement', () => {
  it('recognizes a deadline-limited command timeout before the abort timer fires', async () => {
    const executor = signalExecutor(
      { run: async () => timedOut() },
      new AbortController().signal,
      Date.now() + 60000
    );
    await rejects(executor.run(['fixture']), /scan time budget exceeded/);
  });

  it('preserves a command-specific timeout shorter than the scan budget', async () => {
    const executor = signalExecutor(
      { run: async () => timedOut() },
      new AbortController().signal,
      Date.now() + 60000
    );
    expect((await executor.run(['fixture'], { timeoutMs: 10 })).code).toBe(124);
  });

  it('checks an expired deadline even when its abort timer has not run', async () => {
    await rejects(
      environmentScope({ executor: {} }, undefined, () => [], Date.now() - 1),
      /scan time budget exceeded/
    );
  });

  itUnless(sandboxed)(
    'retains partial findings when the command deadline wins the timer race',
    async () => {
      const root = tempRoot();
      const env = fixtureEnv(root);
      const run = env.executor.run;
      env.executor.run = (argv, options) =>
        argv[0] === 'deadline-fixture' ? timedOut() : run(argv, options);
      SCANNERS.deadlineFixture = async (context) => {
        context.emit(
          makeItem(env, { rule: 'fixture', path: root, bytes: 8192 })
        );
        await context.env.run(['deadline-fixture']);
        return [];
      };
      try {
        const report = await scan(
          scanInput(env, [], {
            scanners: ['deadlineFixture'],
            scanBudget: 60000,
          })
        );
        expect(report.environments[0].scanStatus).toBe('budget-exceeded');
        expect(report.items.length).toBe(1);
        expect(report.items[0].blockers.join(' ')).toMatch(/incomplete/);
      } finally {
        delete SCANNERS.deadlineFixture;
        removeRoot(root);
      }
    }
  );
});
