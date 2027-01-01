import path, { join } from 'node:path';
import { describe, expect, it } from 'test-anywhere';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { writeFileSync } from 'node:fs';
import { parseCli, runCli } from '../src/cli.js';
import { ScanPolicy, parseMountInfo } from '../src/env/policy.js';
import { discoverDrives, localDrives } from '../src/drives.js';
import { formatReport } from '../src/report.js';
import { scan } from '../src/scan.js';
import { scopeKey } from '../src/scan-state.js';
import { formatUsage, usage } from '../src/usage.js';
import { fakeApi, fakeIo } from './helpers/doubles.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed, notLinux } from './helpers/skip.js';

const archive = '/home/konard/Archive SSD';
const mounts = [
  '1 0 8:18 / / rw - ext4 /dev/sdb2 rw',
  '2 1 8:1 / /home/konard/Archive\\040SSD rw - ext4 /dev/sda1 rw',
  '3 1 8:1 / /mirror rw - ext4 /dev/sda1 rw',
  '4 1 8:18 /etc/hosts /hosts rw - ext4 /dev/sdb2 rw',
  '5 1 0:5 / /proc rw - proc proc rw',
  '6 1 0:6 / /tmp rw - tmpfs tmpfs rw',
  '7 1 0:7 / /net rw - nfs server:/src rw',
  '8 1 7:0 / /snap ro - squashfs /dev/loop0 ro',
].join('\n');

describe('mounted host drives', () => {
  it('deduplicates devices, decodes paths and keeps selected mounts protected', () => {
    const table = parseMountInfo(mounts);
    expect(localDrives(table).map((drive) => drive.path)).toEqual([
      '/',
      archive,
    ]);
    const env = { path: path.posix };
    const policy = new ScanPolicy(env, { roots: ['/', archive] }, table);
    expect(policy.allows(archive)).toBe(true);
    expect(policy.removalReason('/home/konard')).toMatch(/mounted/);
    expect(policy.removalReason(archive)).toMatch(/mounted/);
    expect(policy.removalReason(`${archive}/cache`)).toBe(null);

    // A Linux environment can be simulated with Windows host paths.
    const tableOnWindows = parseMountInfo(
      '21 20 0:1 / C:\\project\\image ro - overlay overlay ro'
    );
    const windows = new ScanPolicy({ path: path.win32 }, {}, tableOnWindows);
    expect(windows.allows('C:\\project\\image\\cache')).toBe(false);
  });

  it('searches a selected writable drive below a read-only system root', () => {
    const table = parseMountInfo(mounts.replace('/ / rw', '/ / ro'));
    const policy = new ScanPolicy(
      { path: path.posix, kind: 'host' },
      { roots: [archive], allDrives: true },
      table
    );
    expect(policy.allows('/home/cache')).toBe(false);
    expect(policy.allows(`${archive}/cache`)).toBe(true);
    expect(policy.allows('/mirror/cache')).toBe(false);
  });

  it('supports macOS drives, Windows drive letters and local df fallback', async () => {
    const discover = (platform, stdout) =>
      discoverDrives({
        platform,
        readText: async () => null,
        run: async () => ({ stdout }),
      });
    const mac = await discover(
      'darwin',
      '/dev/disk1 on / (apfs, read-only)\n/dev/disk2 on /Volumes/My SSD (apfs, local)'
    );
    expect(mac[0].readonly).toBe(true);
    expect(mac[1].path).toBe('/Volumes/My SSD');
    expect((await discover('win32', 'C:\\\r\nD:\\\r\n')).length).toBe(2);
    expect(
      (await discover('linux', '/dev/vda1 100 80 20 80% /my data'))[0].path
    ).toBe('/my data');
  });

  itUnless(sandboxed)(
    'limits --all-drives to report commands and isolates the scan cache',
    async () => {
      for (const command of ['scan', 'usage']) {
        const api = fakeApi();
        const code = await runCli(
          [command, '--all-drives', '--json', '--audit-dir', tempRoot()],
          { api, io: fakeIo() }
        );
        expect(code).toBe(0);
        expect(api.calls[0][1].allDrives).toBe(true);
      }
      const io = fakeIo();
      await runCli(['scan', '--all-drives', '--audit-dir', tempRoot()], {
        api: fakeApi(),
        io,
      });
      expect(io.err.join('\n')).toContain('clean --from FILE');
      expect(() => parseCli(['clean', '--all-drives'])).toThrow(/all-drives/);
      expect(() => parseCli(['usage', '/tmp', '--all-drives'])).toThrow(
        /all-drives/
      );
      expect(scopeKey({ allDrives: true })).not.toBe(scopeKey({}));
    }
  );
});

describe('multi-drive reports', () => {
  itUnless(sandboxed, notLinux)(
    'surfaces an omitted mount and finds real projects on both selected drives',
    async () => {
      const base = tempRoot();
      const primary = join(base, 'home');
      const secondary = join(primary, 'archive');
      const env = fixtureEnv(base);
      env.openPaths = async () => new Set();
      env.processes = async () => [];
      const read = env.readText.bind(env);
      let table = mounts
        .replace(' /tmp rw', ' /tmpfs rw')
        .replace('/home/konard/Archive\\040SSD', secondary);
      env.readText = (file, ...args) =>
        file === '/proc/self/mountinfo'
          ? Promise.resolve(table)
          : read(file, ...args);
      env.diskUsage = async (target) => ({
        total: 100,
        free: target === secondary ? 20 : 10,
        used: target === secondary ? 80 : 90,
      });
      for (const dir of [primary, secondary]) {
        writeBlob(join(dir, 'code.py'));
        writeBlob(join(dir, '__pycache__', 'code.cpython-312.pyc'));
      }
      age(base, 40 * DAY_MS);
      const input = scanInput(env, null, {
        scanners: ['projects'],
        jobs: 1,
        platformIndex: false,
      });
      const normal = await scan(input);
      expect(normal.items.length).toBe(1);
      expect(formatReport(normal)).toContain('--all-drives');
      expect(normal.drives[1].status).toBe('not searched');
      // Keep the all-drive walk inside the fixture, including its first mount.
      table = table.replace(' / / rw', ` / ${primary} rw`);
      const all = await scan({ ...input, allDrives: true });
      expect(all.errors).toEqual([]);
      expect(all.items.length).toBe(2);
      expect(all.drives.map((d) => d.disk.free)).toEqual([10, 20]);
      expect(all.drives.every((d) => d.totals.safe.bytes > 0)).toBe(true);
      expect(all.drives.reduce((sum, d) => sum + d.totals.safe.bytes, 0)).toBe(
        all.totals.safe.bytes
      );
      const excluded = await scan({
        ...input,
        allDrives: true,
        exclude: [secondary],
      });
      expect(excluded.drives[1].status).toBe('excluded');
      expect(excluded.items.length).toBe(1);
    }
  );

  itUnless(sandboxed, notLinux)(
    'walks once per drive and attributes saved items only to their own filesystem',
    async () => {
      const auditDir = tempRoot();
      const seen = [];
      const env = {
        platform: 'linux',
        readText: async () => mounts,
        diskUsage: async () => ({ total: 100, used: 80, free: 20 }),
      };
      const executor = duExecutor(seen);
      const options = { env, executor, auditDir, jobs: 1 };
      const items = [
        '/home/cache',
        `${archive}/cache`,
        `${archive}2/cache`,
      ].map((path, index) => ({ path, env: 'host', bytes: index + 1 }));
      writeFileSync(
        join(auditDir, 'dss-scan-test.json'),
        JSON.stringify({ items, options: { allDrives: true } })
      );
      const normal = await usage(options);
      expect(seen).toEqual(['/']);
      expect(formatUsage(normal)).toContain('--all-drives');
      expect(normal.roots[0].known.freeable).toBe(4);
      seen.length = 0;
      const all = await usage({ ...options, allDrives: true });
      expect(seen).toEqual(['/', archive]);
      expect(all.drives.map((d) => d.known.freeable)).toEqual([4, 2]);
      expect(all.roots.map((root) => root.tree.dss.freeable)).toEqual([4, 2]);
      expect(formatUsage(all)).toContain(archive);
      expect((await usage({ ...options, roots: [archive] })).roots.length).toBe(
        1
      );
      const partial = await usage({
        ...options,
        allDrives: true,
        executor: duExecutor([], null, 1),
      });
      expect(partial.drives[1].status).toBe('partial');
      const failed = await usage({
        ...options,
        allDrives: true,
        executor: duExecutor([], archive),
      });
      expect(failed.roots.length).toBe(1);
      expect(failed.drives[1].error).toContain(archive);
    }
  );
});

function duExecutor(seen, fail, code = 0) {
  return {
    spawn(argv) {
      const root = argv.at(-1);
      seen.push(root);
      if (root === fail) {
        throw new Error(`inaccessible ${root}`);
      }
      const child = new EventEmitter();
      child.stdout = Readable.from([`32\t${root}\n`]);
      child.stderr = Readable.from([]);
      child.stdout.once('end', () => child.emit('close', code));
      return child;
    },
  };
}
