import { expect, it } from 'test-anywhere';
import {
  daemonInfo,
  FakeDockerWorld,
  fakeHostEnv,
  scanWorld,
} from './helpers/fake-docker.js';
import { scanDocker } from '../src/docker/scan.js';
import { attributeStorage, buildReport, filterItems } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { makeItem } from '../src/items.js';
import { resolveOptions } from '../src/options.js';
import { formatReport, formatScanDiagnostics } from '../src/report.js';

function world() {
  const containers = ['a', 'b', 'c', 'd', 'e', 'f', '1', '2', '3'].map(
    (id) => ({ name: id, id, state: 'running', daemon: 'host' })
  );
  containers[6].daemon = null;
  containers[7].daemon = 'other';
  const fake = new FakeDockerWorld({
    host: { info: daemonInfo('one', 'host'), containers },
    other: {
      info: daemonInfo('two', 'child'),
      containers: [{ id: '4', name: 'inner', state: 'running' }],
    },
  });
  const run = fake.run.bind(fake);
  fake.run = (argv) => {
    if (argv[1] === 'exec') {
      const id = argv[2][0];
      if (argv.at(-1) === 'true' && ['e', 'f'].includes(id)) {
        return {
          code: 1,
          stdout: '',
          stderr: id === 'e' ? 'container is not running' : 'sh unavailable',
        };
      }
      if (argv.includes('info') && 'abcd'.includes(id)) {
        const stderr = {
          a: 'permission denied secret',
          b: 'unix:///docker.sock no such file',
          c: 'timed out',
          d: '',
        }[id];
        return { code: stderr ? 1 : 0, stdout: 'bad', stderr };
      }
    }
    return run(argv);
  };
  return fake;
}

it('separates daemon recursion from filesystem coverage and continues after failed exec', async () => {
  const fake = world();
  const { report, result } = await scanWorld(fake, { dockerDepth: 1 });
  const entries = Object.fromEntries(result.containers.map((c) => [c.name, c]));
  for (const [id, status] of Object.entries({
    a: 'denied',
    b: 'absent-socket',
    c: 'timeout',
    d: 'malformed',
    1: 'missing-cli',
    2: 'distinct',
    3: 'duplicate',
    inner: 'depth-limit',
  })) {
    expect(entries[id].daemonProbe.status).toBe(status);
    expect(entries[id].scanned).toBe(id !== 'inner');
  }
  expect(entries['3'].daemonProbe.matchedEnv).toBe('host');
  expect(entries.e.skipReason).toBe('stopped-or-gone');
  expect(entries.f.skipReason).toBe('no-usable-shell');
  expect(result.errors.length).toBe(5);
  expect(JSON.stringify(report)).not.toContain('secret');
  expect(formatScanDiagnostics(report)).toContain('2 running targets skipped');
  expect(
    fake.dockerCalls().some(([cmd]) => ['start', 'stop', 'rm'].includes(cmd))
  ).toBe(false);
});

it('keeps unsupported Desktop measurements out of scan totals and saved previews', async () => {
  const fake = world();
  const env = { ...fakeHostEnv(fake), platform: 'darwin' };
  const options = resolveOptions({
    docker: true,
    containers: ['3'],
    minSize: '1M',
  });
  const docker = await scanDocker(
    { env, executor: env.executor, chain: [] },
    options,
    async (inner) => {
      const items = [360448, 1048576].map((bytes) =>
        makeItem(inner, { path: `/cache/${bytes}`, bytes, rule: 'npm-cache' })
      );
      inner.usageMany = () =>
        inner.writableLayer.measure(
          inner,
          new Map(items.map((i) => [i.path, { bytes: i.bytes }]))
        );
      await attributeStorage(inner, items);
      return items;
    }
  );
  const items = filterItems(docker.items, options);
  expect(items.length).toBe(1);
  expect(items[0].totalBytes).toBe(1048576);
  expect(items[0].sizeUnknown).toBe(true);
  expect(items[0].totalSizeUnknown).toBe(false);
  expect(items[0].bytes).toBe(0);
  const report = buildReport({
    env,
    options,
    items,
    docker,
    environments: docker.environments,
    errors: docker.errors,
    startedAt: options.now(),
  });
  expect(formatScanDiagnostics(report)).toContain('Docker Desktop VM');
  expect(report.totals.safe.items).toBe(0);
  expect(
    (await clean(report, { env, dryRun: true, audit: false })).plannedBytes
  ).toBe(0);
  expect(fake.dockerCalls().some(([cmd]) => cmd === 'diff')).toBe(false);
  const unknown = { ...items[0], totalBytes: 1, totalSizeUnknown: true };
  expect(formatReport({ ...report, items: [unknown] })).toContain(
    'total size unknown'
  );
  expect(
    filterItems(
      [
        unknown,
        {
          ...unknown,
          totalSizeUnknown: false,
          container: { pinnedImage: { bytes: 2000000 } },
        },
      ],
      options
    ).length
  ).toBe(2);
});
