import { expect, it } from 'test-anywhere';
import {
  discoverDrives,
  scanDrives,
  driveRoots,
  driveWarnings,
} from '../src/drives.js';
import { makeItem } from '../src/items.js';
import { driveLines } from '../src/report.js';

it('distinguishes global Data matches from project traversal and auxiliary APFS mounts', async () => {
  const prefix = '/System/Volumes/';
  const mounts = [
    '/',
    ...[
      'Data',
      'VM',
      'Update',
      'xarts',
      'iSCPreboot',
      'Hardware',
      'Preboot',
    ].map((name) => prefix + name),
  ].map((path, i) => ({ source: `/dev/disk${i}`, path, readonly: !i }));
  const env = {
    id: 'host',
    platform: 'darwin',
    scanPolicy: { mounts },
    scanScope: { roots: [] },
  };
  const drives = await discoverDrives(env);
  const item = makeItem(env, {
    path: '/Users/example/Library/Caches/Homebrew',
    scanner: 'global',
    rule: 'homebrew-cache',
    bytes: 2097152,
  });
  scanDrives(env, drives, [item]);
  const data = drives.find((d) => d.path === `${prefix}Data`);
  expect(data.status).toBe('selected paths');
  expect(data.projectStatus).toBe('not searched');
  expect(data.totals.safe.bytes).toBe(item.bytes);
  expect(driveLines({ drives }).join()).toContain('global matches 1');
  expect(driveWarnings(drives, {}, 'scan')).toEqual([]);
  expect(driveRoots({ allDrives: true }, drives)).toEqual([data.path]);
  drives.push({ path: '/Volumes/Work', status: 'not searched' });
  expect(driveWarnings(drives, {}, 'scan').join()).toContain('/Volumes/Work');
  expect(driveWarnings(drives, {}, 'scan').join()).not.toContain('Preboot');
});
