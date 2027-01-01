import { expect } from 'test-anywhere';
import { existsSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { clean } from '../src/clean.js';
import { scan } from '../src/scan.js';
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
  'holds Docker patches through staging and possible rollback, and rechecks idle images',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    const tmp = join(root, 'T');
    env.options.tmpDirs = [tmp];
    const updates = join(tmp, 'DockerDesktopUpdates');
    const patch = writeBlob(join(updates, 'Docker-242831 (249122).delta'));
    const image = writeBlob(join(updates, 'Docker.dmg'));
    const stage = join(
      root,
      'home/Library/Application Support/com.docker.install/in_progress'
    );
    writeBlob(join(stage, 'partial'));
    age(root, 40 * DAY_MS);
    const options = scanInput(env, [], {
      scanners: ['global'],
      only: ['docker-desktop-update-images', 'docker-desktop-update-downloads'],
    });
    let running = true;
    env.processes = async () =>
      running ? [{ pid: 7, name: 'com.docker.backend', cwd: '/' }] : [];
    const handles = new Set();
    env.openPaths = async () => handles;
    const active = await scan(options);
    expect(active.items.length).toBe(3);
    for (const item of active.items) {
      expect(item.blockers.join()).toMatch(/running/);
    }
    running = false;
    handles.add(image);
    expect(
      (await scan(options)).items.find((i) => i.path === image).blockers.join()
    ).toMatch(/in use/);
    handles.clear();
    const idle = await scan(options);
    expect(idle.items.find((i) => i.path === patch).blockers.join()).toMatch(
      /rollback/
    );
    expect(idle.items.find((i) => i.path === image).blockers).toEqual([]);
    const staged = join(stage, 'Docker.app');
    const installed = join(root, 'Applications/Docker.app');
    const plist = writeBlob(join(staged, 'Contents/Info.plist'));
    writeFileSync(
      plist,
      '<plist><dict><key>CFBundleVersion</key><string>249122</string></dict></plist>'
    );
    age(stage, 40 * DAY_MS);
    expect(
      (await scan(options)).items.find((i) => i.path === stage).blockers.join()
    ).toMatch(/staged/);
    running = true;
    await clean(idle, { env, audit: false });
    expect(existsSync(image)).toBe(true);
    running = false;
    await clean(idle, { env, audit: false });
    expect(existsSync(image)).toBe(false);
    expect(existsSync(stage)).toBe(true);
    expect(existsSync(patch)).toBe(true);
    mkdirSync(join(root, 'Applications'));
    renameSync(staged, installed);
    const completed = await scan(options);
    expect(
      completed.items.find((i) => i.path === patch).blockers.join()
    ).toMatch(/rollback/);
  }
);
