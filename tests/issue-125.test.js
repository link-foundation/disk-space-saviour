import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { scan, sealReport } from '../src/scan.js';
import { clean } from '../src/clean.js';
import { formatAudit, formatScanDiagnostics } from '../src/report.js';
import {
  fixtureEnv,
  tempRoot,
  scanInput,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'retains protected WebKit errors and distinct private directory skips across a complete scan and preview',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    env.platform = 'darwin';
    env.tmpDirs = async () => [join(root, 'T')];
    env.openPaths = async () => new Set();
    env.processes = async () => [];
    const parent = join(root, 'C');
    writeBlob(join(parent, 'placeholder'));
    const list = env.list.bind(env);
    env.list = (dirs) => {
      if (dirs === parent) {
        for (const service of ['GPU', 'Networking', 'WebContent']) {
          env.recordAccessError(
            join(parent, `com.apple.WebKit.${service}.Sandbox`),
            { code: 'EPERM' }
          );
          env.recordAccessError(
            join(parent, 'private'),
            { code: 'EACCES' },
            true
          );
        }
      }
      return list(dirs);
    };
    const report = await scan(
      scanInput(env, [], { only: ['macos-metal-cache'] })
    );
    expect(report.environments[0].scanStatus).toBe('complete');
    expect(report.errors.length).toBe(3);
    expect(report.coverage.byCode.EPERM).toBe(3);
    expect(report.coverage.skippedPrivate).toBe(1);
    expect(report.coverage.rules).toEqual(['macos-metal-cache']);
    const audit = await clean(sealReport(JSON.parse(JSON.stringify(report))), {
      env,
      audit: false,
      dryRun: true,
    });
    expect(audit.coverage).toEqual(report.coverage);
    expect(audit.incomplete).toEqual([]);
    for (const text of [formatScanDiagnostics(report), formatAudit(audit)]) {
      expect(text).toContain('EPERM 3');
      expect(text).toContain('OS protection');
      expect(text).toContain('macos-metal-cache');
    }
  }
);
