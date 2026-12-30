import { it, expect } from 'test-anywhere';
import { ShellEnv } from '../src/env/shell.js';
import { containerExecutor } from '../src/exec.js';
import { chainBlocker } from '../src/docker/desktop.js';

const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
function desktop(
  memory = 'max\n0',
  diff = 'A /added\nC /mixed\nA /mixed/file\n'
) {
  const calls = [];
  const executor = {
    label: 'client',
    run: async (argv, options) => {
      calls.push(argv);
      if (argv[1] === 'info') {
        return ok(JSON.stringify({ ID: 'daemon' }));
      }
      if (argv[1] === 'inspect') {
        return ok(
          JSON.stringify([
            {
              Id: 'box',
              State: { Status: 'running' },
              Mounts: [
                { Type: 'bind', Destination: '/bind' },
                { Type: 'volume', Destination: '/volume' },
              ],
            },
          ])
        );
      }
      if (argv[1] === 'diff') {
        expect(options.maxCaptureBytes).toBe(8388608);
        return ok(diff);
      }
      if (argv.includes('/proc/meminfo')) {
        return ok('MemAvailable: 1048576 kB\n');
      }
      if (argv.includes('/sys/fs/cgroup/memory.max')) {
        return ok(memory);
      }
      return { code: 1, stdout: '', stderr: 'denied' };
    },
  };
  const env = new ShellEnv(containerExecutor(executor, 'box'));
  env.writableLayer.desktop = true;
  env.rawUsageMany = async (paths) =>
    new Map(paths.map((p) => [p, { bytes: 4096, files: 1 }]));
  return { env, executor, calls };
}

it('uses in-VM headroom and counts only added roots on Desktop', async () => {
  const { env, calls, executor } = desktop();
  const usage = await env.usageMany([
    '/added',
    '/image',
    '/mixed',
    '/bind',
    '/volume',
    '/var/lib/docker',
  ]);
  expect(usage.get('/added').bytes).toBe(4096);
  expect(usage.get('/image').imageBytes).toBe(4096);
  for (const path of ['/mixed', '/bind', '/volume', '/var/lib/docker']) {
    expect(usage.get(path).bytes).toBe(0);
    expect(usage.get(path).sizeUnknown).toBe(true);
  }
  expect(calls.find((a) => a.includes('/proc/meminfo')).slice(0, 3)).toEqual([
    'docker',
    'exec',
    'box',
  ]);
  expect(
    await chainBlocker(executor, [{ daemonId: 'old', containerId: 'box' }])
  ).toContain('daemon ID');
  expect(
    await chainBlocker(executor, [{ daemonId: 'daemon', containerId: 'old' }])
  ).toContain('container ID');
  await env.openPaths();
  expect(calls.flat().includes('--privileged')).toBe(false);
});

it('fails closed on missing or low memory, invalid records and oversized candidates', async () => {
  for (const memory of ['', '1073741824\n900000000']) {
    const { env, calls } = desktop(memory);
    expect((await env.usage('/added')).sizeUnknown).toBe(true);
    expect(calls.flat().includes('diff')).toBe(false);
  }
  const { env } = desktop(undefined, 'A /added\nincomplete');
  expect((await env.usage('/added')).sizeUnknown).toBe(true);
  const { env: large } = desktop();
  large.rawUsageMany = async () =>
    new Map([['/added', { bytes: 10, files: 100001 }]]);
  expect((await large.usage('/added')).sizeUnknown).toBe(true);
});
