import { expect } from 'test-anywhere';
import { join } from 'node:path';
import {
  existsSync,
  writeFileSync,
  symlinkSync,
  statSync,
  linkSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { tempRoot, writeBlob } from './helpers/fixtures.js';
import { sandboxed, itUnless, notLinux } from './helpers/skip.js';
import { review, reviewCommand } from '../src/review.js';

function fixture() {
  const root = realpathSync(tempRoot());
  const dir = join(root, 'cache');
  const item = {
    id: 'test',
    rule: 'unknown',
    kind: 'state',
    paths: [dir],
    path: dir,
    env: 'host',
    action: { type: 'none' },
    blockers: ['review only'],
    bytes: 0,
  };
  const report = {
    items: [item],
    environments: [{ id: 'host', kind: 'host' }],
  };
  const scope = {
    include: ['all'],
    exclude: [],
    runtime: false,
    legacy: false,
    trim: null,
    unused: null,
  };
  return {
    root,
    dir,
    report,
    scope,
    item,
    run: (plan) => review(report, {}, scope, plan),
  };
}

itUnless(sandboxed, notLinux)(
  'binds an apply to the reviewed paths and keeps omissions, new data and history',
  async () => {
    const { dir, scope, run } = fixture();
    const keep = writeBlob(join(dir, 'keep'));
    const history = writeBlob(join(dir, 'sessions/history'));
    const stale = writeBlob(join(dir, 'stale'));
    const disposable = writeBlob(join(dir, 'disposable'));
    const linked = writeBlob(join(dir, 'linked'));
    linkSync(linked, join(dir, 'other'));
    scope.exclude = [keep];
    const plan = await run();
    expect(plan.groups[0].error).toBeUndefined();
    expect(plan.totals.eligible).toBe(2);
    expect(existsSync(disposable)).toBe(true);
    writeFileSync(stale, 'changed');
    const added = writeBlob(join(dir, 'added'));
    const result = await run(plan);
    expect(result.totals.failed).toBeGreaterThan(0);
    expect(existsSync(disposable)).toBe(false);
    for (const path of [added, history, keep, linked, stale]) {
      expect(existsSync(path)).toBe(true);
    }
  }
);

itUnless(sandboxed, notLinux)(
  'requires reviewed legacy consent, supports trim and reruns',
  async () => {
    const { dir, scope, run, item } = fixture();
    const source = join(dir, 'formal-ai/wikidata');
    item.rule = 'formal-ai-cache';
    item.path = source;
    item.paths = [source];
    const a = writeBlob(join(source, `${'a'.repeat(40)}.json`));
    const b = writeBlob(join(source, `${'b'.repeat(40)}.json`));
    expect((await run()).totals.eligible).toBe(0);
    scope.legacy = true;
    scope.trim = 1;
    const result = await run(await run());
    expect(result.totals.removed).toBe(1);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(true);
    await run(await run());
    expect((await run()).totals.eligible).toBe(0);
  }
);

itUnless(sandboxed, notLinux)(
  'cancel, save and approve a digest without following a swapped path',
  async () => {
    const { root, dir, report } = fixture();
    const path = writeBlob(join(dir, 'one'));
    const messages = [];
    const io = {
      interactive: true,
      stderr: (s) => messages.push(s),
      ask: async () => '',
    };
    const cli = { io, api: { scan: async () => report }, print: () => {} };
    const opts = { auditDir: join(root, 'audit') };
    await reviewCommand(cli, opts, {});
    expect(existsSync(path)).toBe(true);
    const file = join(root, 'plan');
    await reviewCommand(cli, opts, { include: [path], 'save-plan': file });
    const approve = messages.at(-1).split(' ').at(-1);
    expect(JSON.parse(readFileSync(file)).totals.eligible).toBe(1);
    writeFileSync(path, 'updated');
    const code = await reviewCommand(cli, opts, {
      yes: true,
      'apply-plan': file,
      approve,
    });
    expect(code).toBe(1);
    expect(statSync(path).size).toBe(7);
    symlinkSync(path, join(dir, 'alias'));
  }
);
