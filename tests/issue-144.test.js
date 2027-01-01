import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { mkdirSync, symlinkSync } from 'node:fs';
import { scan } from '../src/scan.js';
import { clean } from '../src/clean.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  git,
  pushedRepo,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'compares shallow and nested temporary review checkouts without authorizing removal',
  async () => {
    const root = tempRoot();
    const tmp = join(root, 'tmp');
    const parent = join(tmp, 'job/review/test');
    mkdirSync(parent, { recursive: true });
    const source = pushedRepo(join(root, 'upstream'));
    const deep = join(parent, 'repo');
    const shallow = join(tmp, 'shallow');
    const local = join(parent, 'local');
    const tree = join(parent, 'linked');
    for (const dir of [deep, shallow, local]) {
      git(tmp, 'clone', '-q', `${source}-remote.git`, dir);
      if (dir !== local) {
        git(
          dir,
          'remote',
          'set-url',
          'origin',
          'https://git.example.test/team/review.git'
        );
      }
    }
    git(deep, 'worktree', 'add', '-q', tree);
    writeBlob(join(local, 'README.md'));
    git(local, 'stash', 'push', '-q');
    writeBlob(join(deep, 'node_modules/ignored'));
    writeBlob(join(deep, 'new'));
    git(deep, 'add', 'new');
    writeBlob(join(deep, 'untracked'));
    age(root, 40 * DAY_MS);
    symlinkSync(parent, join(tmp, 'alias'), 'dir');
    const env = fixtureEnv(root);
    env.options.tmpDirs = [tmp];
    env.processes = async () => [{ pid: 1, name: 'job', cwd: local }];
    const options = scanInput(env, [tmp], {
      tempProjects: true,
      only: ['temp-git-clones'],
      safeOnly: true,
    });
    const report = await scan(options);
    const get = (dir) => report.items.find((i) => i.path === dir);
    expect(report.items.length).toBe(4);
    expect(get(deep).discoveryDepth).toBe(4);
    expect(get(shallow).discoveryDepth).toBe(1);
    expect(get(deep).bytes > 0).toBe(true);
    expect(get(deep).blockers.join()).toMatch(/ignored/);
    expect(get(deep).blockers.join()).toMatch(/uncommitted/);
    expect(get(tree).blockers.join()).toMatch(/linked worktree/);
    expect(get(local).blockers.join()).toMatch(/no network remote/);
    expect(get(local).blockers.join()).toMatch(/stash entry/);
    expect(get(local).blockers.join()).toMatch(/active consumer/);
    expect(get(shallow).blockers.join()).toMatch(/recovery unverified/);
    expect(report.totals.safe.bytes).toBe(0);
    const excluded = await scan({ ...options, exclude: [parent] });
    expect(excluded.items.map((i) => i.path)).toEqual([shallow]);
    expect(
      (await scan({ ...options, maxDepth: 3 })).items.map((i) => i.path)
    ).toEqual([shallow]);
  }
);

itUnless(sandboxed)(
  'retains extracted Node CLIs, external links and clean cache clones with missing tracking refs',
  async () => {
    const root = tempRoot();
    const tmp = join(root, 'tmp');
    const node = join(tmp, 'test-run/node-v22.14.0-darwin-arm64');
    const exe = writeBlob(join(node, 'bin/node'));
    writeBlob(join(tmp, 'nvm/node-v22.14.0-darwin-arm64/bin/node'));
    const cli = writeBlob(join(node, 'lib/node_modules/custom/cli'));
    symlinkSync(cli, join(node, 'bin/custom'), 'file');
    symlinkSync(
      writeBlob(join(root, 'external')),
      join(node, 'bin/npm'),
      'file'
    );
    const src = pushedRepo(join(root, 'home/.cache/tool/src'));
    git(src, 'update-ref', '-d', 'refs/remotes/origin/main');
    age(root, 40 * DAY_MS);
    symlinkSync(join(tmp, 'test-run'), join(tmp, 'alias'), 'dir');
    const env = fixtureEnv(root);
    env.options.tmpDirs = [tmp];
    env.processes = async () => [
      { pid: 8, name: 'node', executable: exe, cwd: root },
    ];
    const report = await scan(
      scanInput(env, [], {
        scanners: ['global'],
        safeOnly: true,
        only: ['temp-node-runtimes', 'cached-tool-sources'],
      })
    );
    expect(report.items.length).toBe(2);
    const reasons = (dir) =>
      report.items.find((i) => i.path === dir).blockers.join();
    for (const pattern of [/custom global/, /external/, /active consumer/]) {
      expect(reasons(node)).toMatch(pattern);
    }
    for (const pattern of [
      /unpushed commit/,
      /local ref/,
      /recovery unverified/,
    ]) {
      expect(reasons(src)).toMatch(pattern);
    }
    expect(report.items.every((i) => i.action.type === 'none')).toBe(true);
    const audit = await clean(report, { env, audit: false, dryRun: true });
    expect(audit.plannedBytes).toBe(0);
    expect(audit.skippedSelections.length).toBe(2);
  }
);
