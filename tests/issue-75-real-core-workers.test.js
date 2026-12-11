/**
 * The background worker pool is sized to the physical core count by
 * default (#75): logical threads share execution units, `--jobs`
 * overrides, and `--jobs 1` forces serial work.
 */

import { describe, it, expect } from 'test-anywhere';
import { mkdirSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { linuxCoreCount, realCoreCount } from '../src/cores.js';
import { formatReport } from '../src/report.js';
import { scan } from '../src/scan.js';
import { LocalEnv } from '../src/env/local.js';
import { parseCli, runCli, toOptions } from '../src/cli.js';
import { usage } from '../src/usage.js';
import {
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
} from './helpers/fixtures.js';
import { itUnless, noPosixShell } from './helpers/skip.js';

/** 4 physical cores with hyper-threading: 8 logical CPUs. */
const CPUINFO_4C8T = [
  'processor\t: 0',
  'physical id\t: 0',
  'core id\t\t: 0',
  'processor\t: 1',
  'physical id\t: 0',
  'core id\t\t: 1',
  'processor\t: 2',
  'physical id\t: 0',
  'core id\t\t: 2',
  'processor\t: 3',
  'physical id\t: 0',
  'core id\t\t: 3',
  'processor\t: 4',
  'physical id\t: 0',
  'core id\t\t: 0',
  'processor\t: 5',
  'physical id\t: 0',
  'core id\t\t: 1',
  'processor\t: 6',
  'physical id\t: 0',
  'core id\t\t: 2',
  'processor\t: 7',
  'physical id\t: 0',
  'core id\t\t: 3',
  '',
].join('\n');

describe('physical core detection', () => {
  it('counts unique (physical id, core id) pairs on Linux', () => {
    expect(linuxCoreCount(CPUINFO_4C8T)).toBe(4);
  });

  it('counts cores across sockets, hyper-threaded siblings once', () => {
    const cpu = (processor, physical, core) =>
      [
        `processor\t: ${processor}`,
        `physical id\t: ${physical}`,
        `core id\t\t: ${core}`,
      ].join('\n');
    const twoSockets = [
      cpu(0, 0, 0),
      cpu(1, 0, 1),
      cpu(2, 1, 0),
      cpu(3, 1, 1),
      // Hyper-threaded siblings share (physical id, core id).
      cpu(4, 0, 0),
      cpu(5, 0, 1),
      cpu(6, 1, 0),
      cpu(7, 1, 1),
      '',
    ].join('\n');
    expect(linuxCoreCount(twoSockets)).toBe(4);
  });

  it('returns 0 when cpuinfo has no core ids, so callers fall back', () => {
    expect(linuxCoreCount('processor\t: 0\nmodel name\t: ARM\n')).toBe(0);
  });

  it('reads hw.physicalcpu on macOS', () => {
    const calls = [];
    const count = realCoreCount({
      platform: 'darwin',
      run: (command, args) => {
        calls.push([command, args]);
        return '6\n';
      },
    });
    expect(count).toBe(6);
    expect(calls).toEqual([['sysctl', ['-n', 'hw.physicalcpu']]]);
  });

  it('reads NumberOfCores on Windows', () => {
    const count = realCoreCount({
      platform: 'win32',
      run: () => '8\r\n',
    });
    expect(count).toBe(8);
  });

  it('falls back to OS parallelism when detection fails', () => {
    const broken = realCoreCount({
      platform: 'linux',
      readCpuInfo: () => {
        throw new Error('no cpuinfo');
      },
    });
    expect(broken).toBe(os.availableParallelism?.() ?? os.cpus().length);
    const unknown = realCoreCount({ platform: 'freebsd' });
    expect(unknown).toBe(os.availableParallelism?.() ?? os.cpus().length);
  });
});

describe('worker pool sizing', () => {
  it('defaults to the physical core count', () => {
    const env = new LocalEnv({ label: 'test' });
    expect(env.jobs).toBe(realCoreCount());
    expect(env.jobs).toBeGreaterThanOrEqual(1);
  });

  it('honours an explicit jobs option and ignores nonsense', () => {
    expect(new LocalEnv({ jobs: 2 }).jobs).toBe(2);
    expect(new LocalEnv({ jobs: 1 }).jobs).toBe(1);
    expect(new LocalEnv({ jobs: 0 }).jobs).toBe(realCoreCount());
    expect(new LocalEnv({ jobs: 'many' }).jobs).toBe(realCoreCount());
  });

  it('never lists more entries than the pool allows at once', async () => {
    const root = tempRoot('dss-jobs-');
    try {
      const dir = path.join(root, 'many');
      mkdirSync(dir);
      for (let index = 0; index < 24; index++) {
        writeFileSync(path.join(dir, `f${index}`), 'x');
      }
      for (const jobs of [1, 2]) {
        let active = 0;
        let peak = 0;
        const counting = {
          ...fsp,
          lstat: async (target) => {
            active++;
            peak = Math.max(peak, active);
            try {
              return await fsp.lstat(target);
            } finally {
              active--;
            }
          },
        };
        const env = new LocalEnv({ label: 'test', jobs, fileFs: counting });
        const entries = await env.list(dir);
        expect(entries.length).toBe(24);
        expect(peak).toBeLessThanOrEqual(jobs);
        if (jobs === 1) {
          expect(peak).toBe(1);
        }
      }
    } finally {
      removeRoot(root);
    }
  });
});

describe('--jobs flag', () => {
  it('maps --jobs and its --workers alias to library options', () => {
    expect(toOptions(parseCli(['scan', '--jobs', '3']).values).jobs).toBe(3);
    expect(toOptions(parseCli(['scan', '--workers', '5']).values).jobs).toBe(5);
    expect(toOptions(parseCli(['scan']).values).jobs).toBeUndefined();
  });

  it('rejects values below 1 and non-integers with exit code 2', async () => {
    for (const argv of [
      ['--jobs', '0'],
      ['--jobs', 'x'],
      ['--workers', '-2'],
    ]) {
      const code = await runCli(['scan', ...argv], {
        io: {
          stdout: () => {},
          stderr: () => {},
          interactive: false,
          ask: async () => 'n',
        },
        api: {
          scan: () => {
            throw new Error('must not scan');
          },
        },
      });
      expect(code).toBe(2);
    }
  });

  it('sizes the scan worker pool from the flag', async () => {
    const root = tempRoot('dss-jobs-scan-');
    try {
      // fixtureEnv stubs host tools (`brew cleanup --dry-run` alone takes
      // tens of seconds on a macOS runner) and scopes liveness to the root.
      const env = fixtureEnv(root);
      const report = await scan(scanInput(env, [root], { jobs: 2 }));
      expect(report.environments[0].jobs).toBe(2);
      expect(formatReport(report)).toMatch(/2 workers/);
    } finally {
      removeRoot(root);
    }
  });
});

describe('usage worker pool', () => {
  itUnless(noPosixShell)(
    'walks every root inside the pool and reports the size',
    async () => {
      const root = tempRoot('dss-usage-jobs-');
      try {
        for (const name of ['a', 'b']) {
          mkdirSync(path.join(root, name));
          writeFileSync(path.join(root, name, 'data'), Buffer.alloc(2048, 1));
        }
        const report = await usage({
          roots: [path.join(root, 'a'), path.join(root, 'b')],
          minSize: 1024,
          platform: 'linux',
          jobs: 2,
          auditDir: path.join(root, 'no-audit'),
        });
        expect(report.jobs).toBe(2);
        expect(report.roots.map((walked) => walked.root)).toEqual([
          path.join(root, 'a'),
          path.join(root, 'b'),
        ]);
      } finally {
        removeRoot(root);
      }
    }
  );
});
