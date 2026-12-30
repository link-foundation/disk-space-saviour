import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { usage } from '../src/usage.js';
import { scan, revalidateReport } from '../src/scan.js';
import { buildGapReport } from '../src/gaps.js';
import { runCli } from '../src/cli.js';
import { fakeIo, fakeApi } from './helpers/doubles.js';
import {
  fixtureEnv,
  tempRoot,
  writeBlob,
  scanInput,
} from './helpers/fixtures.js';
import { itUnless, sandboxed, notLinux } from './helpers/skip.js';

itUnless(sandboxed, notLinux)(
  'uses a selected baseline and separates filtered or timed-out evidence from genuine gaps',
  async () => {
    const auditDir = tempRoot();
    const home = join(auditDir, 'home');
    const env = fixtureEnv(auditDir);
    env.processes = async () => [];
    env.openPaths = async () => new Set();
    for (const path of [
      '.codex/sessions',
      '.cache/formal-ai/ephemeral',
      '.nvm/versions/node/v22.0.0',
      'other',
    ]) {
      writeBlob(join(home, path, 'payload'));
    }
    const full = await scan(scanInput(env, [home], { platformIndex: false }));
    const save = (type, day, value) => {
      const file = join(
        auditDir,
        `dss-${type}-2026-01-0${day}T00-00-00-000Z-test.json`
      );
      writeFileSync(file, JSON.stringify(value));
      return file;
    };
    const baseline = save('scan', 1, full);
    const narrow = await scan(scanInput(env, [home], { only: ['npm-cache'] }));
    save('clean', 2, { report: narrow, dryRun: true, entries: [] });
    const compare = async (file) => {
      const report = await usage({
        auditDir,
        baseline: file,
        roots: [home],
        minSize: 1,
        jobs: 1,
        env,
      });
      return buildGapReport(report, { threshold: 1 });
    };
    const filtered = await compare();
    expect(filtered.scan.filters.only).toEqual(['npm-cache']);
    expect(filtered.totals.count).toBe(0);
    expect(filtered.unverified.length > 0).toBe(true);
    const observed = await compare(baseline);
    expect(observed.scan.ageMs >= 0).toBe(true);
    expect(observed.gaps.map((g) => g.path)).toEqual([join(home, 'other')]);
    const rebuilt = await revalidateReport(JSON.parse(JSON.stringify(narrow)), {
      env,
      minSize: 1,
    });
    const restricted = await compare(save('clean', 2, { report: rebuilt }));
    expect(restricted.gaps.length).toBe(0);
    expect(restricted.scan.limitations.join()).toContain(
      'saved cleanup selection'
    );
    full.environments[0].scanStatus = 'budget-exceeded';
    save('scan', 3, full);
    const incomplete = await compare();
    expect(incomplete.gaps.length).toBe(0);
    expect(incomplete.unverified[0].reason).toContain('incomplete');
    const io = fakeIo();
    const api = fakeApi({
      usageReport: await usage({
        auditDir,
        env,
        roots: [home],
        minSize: 1,
        jobs: 1,
      }),
    });
    await runCli(['gaps', '--create-issue', '--json', '--gap-min-size', '1'], {
      io,
      api,
      env: {},
      runner: {
        run: () => {
          throw new Error('no network expected');
        },
      },
    });
    expect(io.err.join()).toContain('unverified');
  }
);
