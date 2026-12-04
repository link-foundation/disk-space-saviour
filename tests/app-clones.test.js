/**
 * Chromium code-sign clones can hard-link the main executable. Keep liveness
 * checks under both paths; bundle-exclusive allocation remains unverified
 * regardless of executable inode identity and contributes zero estimated bytes.
 */

import { describe, it, expect } from 'test-anywhere';
import { existsSync, linkSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { emergency } from '../src/emergency.js';
import { scan } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { formatReport } from '../src/report.js';
import { scanItems, scanCoverage } from '../src/usage.js';
import { itUnless, sandboxed } from './helpers/skip.js';
import {
  age,
  DAY_MS,
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';

const exe = 'Google Chrome.app/Contents/MacOS/Google Chrome';

async function cloneFixture(callback, { installedBuild }) {
  const root = tempRoot();
  const installed = join(root, 'home', 'Applications', exe);
  const clone = join(
    root,
    'user/X/com.google.Chrome.code_sign_clone/code_sign_clone.abc'
  );
  const cloned = join(clone, exe.replace('.app/', '.app.bundle/'));
  writeBlob(installed, 8192);
  writeBlob(join(clone, 'Google Chrome.app.bundle/Contents/Info.plist'), 8192);
  if (installedBuild) {
    mkdirSync(dirname(cloned), { recursive: true });
    linkSync(installed, cloned);
  } else {
    writeBlob(cloned, 8192);
  }
  age(root, 40 * DAY_MS);
  const env = fixtureEnv(root);
  // Hosted macOS runners have a real Chrome installation outside the fixture.
  const stat = env.stat.bind(env);
  env.stat = (target) =>
    target === env.path.join('/Applications', exe)
      ? Promise.resolve(null)
      : stat(target);
  env.options.tmpDirs = [join(root, 'user', 'T')];
  env.openPaths = async () => new Set();
  const options = scanInput(env, [], { scanners: ['global'] });
  const itemOf = async () =>
    (await scan(options)).items.find(
      (item) => item.rule === 'chromium-code-sign-clones'
    );
  try {
    await callback({ env, clone, installed, cloned, options, itemOf });
  } finally {
    removeRoot(root);
  }
}

describe('Chromium code-sign clones', () => {
  it('keeps a clone whose executable runs from the installed app', () =>
    cloneFixture(
      async ({ env, installed, itemOf }) => {
        env.openPaths = async () => new Set([installed]);
        const item = await itemOf();
        expect(item.blockers.join('\n')).toMatch(/in use: .*Google Chrome is/);
        expect(item.bytes).toBe(0);
        expect(item.reason).toMatch(/may share its disk blocks/);
      },
      { installedBuild: true }
    ));

  it('explains a clone of the installed build it does not offer', () =>
    cloneFixture(
      async ({ clone, options }) => {
        const report = await scan({ ...options, minSize: '1K' });
        expect(
          report.items.some((item) => item.rule === 'chromium-code-sign-clones')
        ).toBe(false);
        const [shared] = report.shared;
        expect(shared.path).toBe(clone);
        expect(shared.sharedWith).toMatch(/Google Chrome\.app$/);
        expect(shared.apparentBytes > 0).toBe(true);
        expect(formatReport(report)).toMatch(
          /APFS CLONES \(SHARING UNVERIFIED\) {2}1 item, .* 0 B counted as reclaimable/
        );
        if (process.platform === 'win32') {
          // `dss usage` walks with du and compares POSIX paths.
          return;
        }
        const coverage = scanCoverage(
          dirname(clone),
          scanItems(report, 'linux')
        );
        expect(coverage.freeable).toBe(0);
        expect(coverage.shared.bytes).toBe(shared.apparentBytes);
      },
      { installedBuild: true }
    ));

  it('keeps a clone a browser started before an update runs', () =>
    cloneFixture(
      async ({ env, cloned, itemOf }) => {
        env.openPaths = async () => new Set([cloned]);
        expect((await itemOf()).blockers.join('\n')).toMatch(/in use/);
      },
      { installedBuild: false }
    ));

  it('excludes a different-inode clone of an old build from all reclaimable totals', () =>
    cloneFixture(
      async ({ env, clone, installed, cloned, itemOf, options }) => {
        expect(statSync(installed).ino === statSync(cloned).ino).toBe(false);
        const item = await itemOf();
        expect(item.bytes).toBe(0);
        expect(item.sharingUncertain).toBe(true);
        const report = await scan(options);
        expect(report.totals.safe.bytes).toBe(0);
        expect(report.shared[0].apparentBytes > 0).toBe(true);
        const result = await clean(report, {
          env,
          docker: false,
          audit: false,
        });
        expect(result.freedBytes).toBe(0);
        expect(existsSync(clone)).toBe(true);
        env.diskUsage = async () => ({ total: 1e9, free: 0, used: 1e9 });
        const dry = await emergency({
          ...options,
          report,
          path: clone,
          free: '1K',
          dryRun: true,
          audit: false,
        });
        expect(dry.goalMet).toBe(false);
        expect(dry.plannedBytes).toBe(0);
      },
      { installedBuild: false }
    ));

  it('keeps clones conservative when the installed app is missing', () =>
    cloneFixture(
      async ({ installed, options }) => {
        rmSync(installed);
        const report = await scan(options);
        expect(report.totals.safe.bytes).toBe(0);
        expect(report.shared[0].sharedWith).toBe(null);
        expect(formatReport(report)).toContain(
          'exclusive allocation unverified'
        );
      },
      { installedBuild: false }
    ));

  itUnless(
    sandboxed,
    process.platform !== 'darwin' && 'cp -c requires macOS APFS'
  )('excludes a real cp -c bundle clone with a distinct executable inode', () =>
    cloneFixture(
      async ({ clone, installed, cloned, options }) => {
        const source = dirname(dirname(dirname(installed)));
        const destination = dirname(dirname(dirname(cloned)));
        rmSync(destination, { recursive: true });
        execFileSync('cp', ['-cR', source, destination]);
        age(clone, 40 * DAY_MS);
        expect(statSync(installed).ino === statSync(cloned).ino).toBe(false);
        const report = await scan(options);
        expect(report.totals.safe.bytes).toBe(0);
        expect(report.shared[0].sharingUncertain).toBe(true);
      },
      { installedBuild: false }
    )
  );

  itUnless(sandboxed)(
    'skips a clone whose executable runs after the scan',
    () =>
      cloneFixture(
        async ({ env, clone, installed, options }) => {
          const report = await scan(options);
          env.openPaths = async () => new Set([installed]);
          const audit = await clean(report, {
            env,
            tier: 'safe',
            docker: false,
            audit: false,
          });
          const entry = audit.entries.find((e) => e.path === clone);
          expect(entry.status).toBe('skipped');
          expect(entry.reason).toMatch(/in use: .*Google Chrome is/);
          expect(existsSync(clone)).toBe(true);
        },
        { installedBuild: true }
      )
  );
});
