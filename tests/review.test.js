import { runProcess } from '../src/exec.js';
import { createHash } from 'node:crypto';
import { expect } from 'test-anywhere';
import { join } from 'node:path';
import {
  existsSync,
  chmodSync,
  lstatSync,
  openSync,
  closeSync,
  unlinkSync,
  writeFileSync,
  symlinkSync,
  statSync,
  linkSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { tempRoot, writeBlob } from './helpers/fixtures.js';
import { sandboxed, itUnless, notLinux } from './helpers/skip.js';
import { review, reviewCommand } from '../src/review.js';

// Ubuntu runners can create group-writable directories. Model a private
// owner-only cache without changing the runner's process-wide umask.
function privateTree(root) {
  chmodSync(root, 0o700);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      privateTree(join(root, entry.name));
    }
  }
}

// Limit the process inventory to the fixture owner. Its real descriptors
// exercise writer checks without depending on unrelated CI service permissions.
function processFixture(limited = false) {
  return {
    executor: {
      run(argv, options) {
        const prelude = `
import os
from pathlib import Path
original_iterdir = Path.iterdir
def fixture_iterdir(path):
    owner = Path("/proc") / str(os.getppid())
    if path == Path("/proc"):
        return iter([owner])
    if path == owner / "fd" and ${limited ? 'True' : 'False'}:
        raise PermissionError("restricted handle visibility")
    return original_iterdir(path)
Path.iterdir = fixture_iterdir
`;
        return runProcess(
          [...argv.slice(0, -1), prelude + argv.at(-1)],
          options
        );
      },
    },
  };
}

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
    run: (plan) => {
      if (!plan) {
        privateTree(root);
      }
      return review(report, { env: processFixture() }, scope, plan);
    },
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
    expect(plan.groups[0].rows.find((r) => r.path === disposable).hold).toBe(
      null
    );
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
    const opts = { env: processFixture(), auditDir: join(root, 'audit') };
    privateTree(root);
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

itUnless(sandboxed, notLinux)(
  'keeps current and rollback releases and retires only an exact offline duplicate',
  async () => {
    const { root, dir } = fixture();
    const base = join(dir, 'formal-ai/ephemeral');
    const home = join(base, 'one/.codex');
    const pkg = join(home, 'packages/app-server-daemon');
    const target = join(pkg, 'releases/0.1.0-x86_64-unknown-linux-gnu');
    const shared = join(
      root,
      '.codex/packages/app-server-daemon/releases/0.1.0-x86_64-unknown-linux-gnu'
    );
    for (const p of [target, shared]) {
      writeBlob(join(p, 'bin/codex'));
      symlinkSync('bin/codex', join(p, 'codex'));
      writeFileSync(
        join(p, 'codex-package.json'),
        JSON.stringify({
          version: '0.1.0',
          target: 'x86_64-unknown-linux-gnu',
          entrypoint: 'bin/codex',
        })
      );
    }
    writeBlob(join(pkg, 'releases/live/codex'));
    writeBlob(join(pkg, 'releases/previous/codex'));
    writeBlob(join(pkg, 'install.lock'), 0);
    writeBlob(join(home, 'app-server-daemon/daemon.lock'), 0);
    const history = writeBlob(join(home, 'sessions/record'));
    const current = join(pkg, 'current');
    symlinkSync('releases/live', current);
    const s = lstatSync(current, { bigint: true });
    const timestamp = s.ctimeNs.toString();
    writeFileSync(
      join(pkg, 'selection-history'),
      `live\nprevious\n${s.dev} ${s.ino} ${timestamp.slice(0, -9)}.${timestamp.slice(-9)}\n`
    );
    const run = runtimeWorker(root, base, target);
    const plan = await run();
    const rows = plan.rows.filter((r) => r.status === 'planned');
    expect(rows.length).toBe(5);
    expect(plan.rows.find((r) => r.path.endsWith('/previous')).category).toBe(
      'rollback release'
    );
    expect(plan.rows.find((r) => r.path.endsWith('/live')).category).toBe(
      'current release'
    );
    const applied = await run(
      Object.fromEntries(rows.map((r) => [r.path, r.proof]))
    );
    expect(applied.checks.protectedChanged.length).toBe(0);
    expect(existsSync(target)).toBe(false);
    expect(
      existsSync(history) && existsSync(shared) && existsSync(current)
    ).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'uses provider last-use records, and refuses a lost offline copy',
  async () => {
    const { dir, root, scope, item, run } = fixture();
    const source = join(dir, 'formal-ai/http');
    item.rule = 'formal-ai-cache';
    item.path = source;
    item.paths = [source];
    const file = writeBlob(join(source, 'object'));
    const copy = writeBlob(join(root, 'copy'));
    const record = {
      exclusive: true,
      pinned: false,
      lastUseMs: 100,
      offlineCopy: copy,
      sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
    };
    writeFileSync(
      join(dir, 'formal-ai/inventory.json'),
      JSON.stringify({
        schema: 'formal-ai/cache/v1',
        entries: { 'http/object': record },
      })
    );
    scope.unused = 99;
    expect((await run()).totals.eligible).toBe(0);
    scope.unused = 101;
    const plan = await run();
    expect(plan.totals.eligible).toBe(1);
    writeFileSync(copy, 'changed');
    expect((await run(plan)).totals.failed).toBe(1);
    expect(existsSync(file)).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'bounds legacy plan overhead and honors exclusions even in grouped listings',
  async () => {
    const { dir, scope, item, run } = fixture();
    const source = join(dir, 'formal-ai/tatoeba');
    item.rule = 'formal-ai-cache';
    item.paths = [source];
    item.path = source;
    const name = (n) =>
      join(source, `${n.toString(16).padStart(40, '0')}.json`);
    for (let i = 0; i < 1025; i++) {
      writeBlob(name(i), 1);
    }
    scope.exclude = [name(1)];
    scope.legacy = true;
    scope.trim = 4096;
    const plan = await run();
    expect(plan.groups[0].rows.length).toBeLessThan(10);
    expect(plan.totals.eligible).toBe(1);
    const applied = await run(plan);
    expect(applied.totals.removed).toBe(1);
    expect(existsSync(name(1))).toBe(true);
    expect(existsSync(name(0))).toBe(false);
  }
);

itUnless(sandboxed, notLinux)(
  'rejects a newly opened file and a symlink substitution after review',
  async () => {
    const { dir, root, run } = fixture();
    const target = writeBlob(join(dir, 'target'));
    const switched = writeBlob(join(dir, 'switched'));
    const outside = writeBlob(join(root, 'outside'));
    const plan = await run();
    unlinkSync(switched);
    symlinkSync(outside, switched);
    const fd = openSync(target, 'a');
    try {
      const audit = await run(plan);
      expect(audit.totals.removed).toBe(0);
      expect(audit.totals.failed).toBeGreaterThan(0);
      expect(existsSync(outside) && existsSync(target)).toBe(true);
    } finally {
      closeSync(fd);
    }
  }
);

itUnless(sandboxed, notLinux)(
  'checks only explicitly selected interactive rows and leaves others alone',
  async () => {
    const { dir, root, report } = fixture();
    const selected = writeBlob(join(dir, 'a'));
    const other = writeBlob(join(dir, 'b'));
    privateTree(root);
    const answers = ['2', 'y'];
    const cli = {
      api: { scan: async () => report },
      io: {
        interactive: true,
        ask: async () => answers.shift(),
        stderr: () => {},
      },
      print: () => {},
    };
    expect(
      await reviewCommand(
        cli,
        { env: processFixture(), auditDir: join(root, 'audit') },
        {}
      )
    ).toBe(0);
    expect(existsSync(selected)).toBe(false);
    expect(existsSync(other)).toBe(true);
  }
);

function runtimeWorker(root, base, target) {
  const worker = readFileSync('src/review.py', 'utf8');
  return async (approved = null) => {
    if (!approved) {
      privateTree(root);
    }
    const input = {
      container: false,
      items: [
        {
          id: 'home',
          paths: [base],
          kind: 'state',
          rule: 'formal-ai-cache',
          consent: null,
        },
      ],
      env: 'host',
      include: [target],
      exclude: [],
      runtime: true,
      legacy: false,
      trim: null,
      unused: null,
      providerRoots: [base],
      mounts: [],
      approved,
    };
    const result = await processFixture().executor.run(
      ['python3', '-I', '-B', '-c', worker],
      {
        env: { HOME: root },
        input: JSON.stringify(input),
      }
    );
    expect(result.stderr).toBe('');
    return JSON.parse(result.stdout);
  };
}

itUnless(sandboxed, notLinux)(
  'distinguishes missing origins, edited checkouts and verified offline plugins',
  async () => {
    const { root, dir } = fixture();
    const base = join(dir, 'formal-ai/ephemeral');
    const path = join(base, 'two/.codex/.tmp/plugins');
    const mirror = join(root, '.codex/.tmp/plugins');
    const git = async (cwd, ...args) => {
      const result = await runProcess(['git', '-C', cwd, ...args]);
      expect(result.code).toBe(0);
      return result.stdout.trim();
    };
    writeBlob(join(path, 'plugin'));
    writeBlob(`${path}.lock`, 0);
    await git(path, 'init', '-q');
    await git(path, 'add', 'plugin');
    await git(
      path,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.org',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture'
    );
    writeFileSync(`${path}.sha`, await git(path, 'rev-parse', 'HEAD'));
    const run = runtimeWorker(root, base, path);
    const reason = async () =>
      (await run()).rows.find((r) => r.path === path).hold;
    expect(await reason()).toContain('plugins.sync.lock');
    writeBlob(`${path}.sync.lock`, 0);
    expect(await reason()).toContain('missing origin');
    await git(
      path,
      'remote',
      'add',
      'origin',
      'https://example.org/plugins.git'
    );
    await git(root, 'clone', '--no-local', '-q', path, mirror);
    await git(
      mirror,
      'remote',
      'set-url',
      'origin',
      'https://example.org/plugins.git'
    );
    const local = writeBlob(join(path, 'local'));
    expect(await reason()).toContain('local edits');
    unlinkSync(local);
    const plan = await run();
    expect(plan.rows.find((r) => r.path === path).hold).toBe(null);
    const applied = await run(
      Object.fromEntries(
        plan.rows
          .filter((r) => r.status === 'planned')
          .map((r) => [r.path, r.proof])
      )
    );
    expect(applied.rows.find((r) => r.path === path).status).toBe('removed');
    expect(existsSync(mirror)).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'reports stale discovery and records interrupted approval without deleting',
  async () => {
    const { root, dir, report } = fixture();
    const path = writeBlob(join(dir, 'stays'));
    const saved = join(root, 'plan');
    const out = [];
    const cli = {
      api: { scan: async () => ({ ...report }) },
      loadReport: async () => ({
        items: [...report.items, { id: 'gone' }],
        coverage: { partial: true },
      }),
      io: { interactive: false, stderr: (s) => out.push(s) },
      print: () => {},
    };
    const opts = { env: processFixture(), auditDir: join(root, 'audit') };
    privateTree(root);
    await reviewCommand(cli, opts, {
      include: [path],
      from: 'old',
      'save-plan': saved,
    });
    const plan = JSON.parse(readFileSync(saved));
    expect(plan.stale[0].id).toBe('gone');
    expect(plan.sourceCoverage.partial).toBe(true);
    const result = await reviewCommand(
      cli,
      { ...opts, signal: AbortSignal.abort() },
      { yes: true, 'apply-plan': saved, approve: out[0].split(' ').at(-1) }
    );
    expect(result).toBe(1);
    expect(existsSync(path)).toBe(true);
    const records = readdirSync(opts.auditDir).map((file) =>
      JSON.parse(readFileSync(join(opts.auditDir, file)))
    );
    expect(
      records.some(
        (r) => r.incomplete && r.plan.groups[0].error.includes('Interrupted')
      )
    ).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'never redirects an unavailable container to a matching host file',
  async () => {
    const { dir, report, item, run } = fixture();
    const target = writeBlob(join(dir, 'host'));
    report.environments = [{ id: 'nested', kind: 'container', chain: [] }];
    item.env = 'nested';
    const plan = await run();
    expect(plan.groups[0].error).toContain('identity');
    expect((await run(plan)).totals.removed).toBe(0);
    expect(existsSync(target)).toBe(true);
  }
);

itUnless(sandboxed, notLinux)(
  'holds reviewed targets when same-user handles become unreadable',
  async () => {
    const { dir, report, scope, run } = fixture();
    const file = writeBlob(join(dir, 'held'));
    const plan = await run();
    expect(plan.totals.eligible).toBe(2);
    const result = await review(
      report,
      { env: processFixture(true) },
      scope,
      plan
    );
    expect(result.groups[0].limited).toBe(true);
    expect(result.groups[0].rows.find((r) => r.path === file).hold).toContain(
      'incomplete same-user'
    );
    expect(result.totals.removed).toBe(0);
    expect(existsSync(file)).toBe(true);
  }
);
