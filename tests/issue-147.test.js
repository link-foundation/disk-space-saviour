import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { scan } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { runCli } from '../src/cli.js';
import { fakeIo, fakeApi } from './helpers/doubles.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'shares preview probes, keeps stdout JSON and refreshes each removal',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    for (let i = 0; i < 6; i++) {
      writeBlob(join(root, String(i), '.pytest_cache/data'));
    }
    age(root, 40 * DAY_MS);
    let handles = 0,
      processes = 0;
    env.processes = async () => {
      processes++;
      return [];
    };
    env.openPaths = async () => {
      if (handles === 0) {
        await delay(30);
      }
      handles++;
      return new Set();
    };
    const report = await scan(
      scanInput(env, [root], { scanners: ['projects'] })
    );
    handles = processes = 0;
    const io = fakeIo();
    const api = fakeApi();
    api.clean = async (_, options) =>
      clean(report, {
        env,
        dryRun: true,
        audit: false,
        onRecheckProgress: options.onRecheckProgress,
        recheckProgressMs: 5,
      });
    expect(
      await runCli(['clean', '--fresh', '--json', '--dry-run'], { io, api })
    ).toBe(0);
    expect(io.err.join()).toMatch(/0\/6 checked, \d+s elapsed/);
    expect(JSON.parse(io.out.join('')).entries.length).toBe(6);
    expect([handles, processes]).toEqual([1, 1]);
    handles = processes = 0;
    await clean(report, { env, audit: false });
    expect(handles >= 6 && processes >= 6).toBe(true);
  }
);
