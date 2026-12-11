/**
 * Common developer caches that had no rule: HuggingFace, thumbnails,
 * vscode-cpptools, TabNine models, Helm and the Firefox Snap profile.
 */

import { describe, it, expect } from 'test-anywhere';
import { join } from 'node:path';

import { scan } from '../src/scan.js';
import {
  DAY_MS,
  age,
  fixtureEnv,
  removeRoot,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';

const RULES = [
  'huggingface-cache',
  'thumbnails-cache',
  'vscode-cpptools-cache',
  'tabnine-models',
  'helm-repo-cache',
  'firefox-http-caches',
];

describe('common developer caches', () => {
  it('finds each cache and leaves TabNine user data alone', async () => {
    const root = tempRoot('dss-common-caches-');
    try {
      const home = join(root, 'home');
      const expected = new Map([
        ['huggingface-cache', join(home, '.cache', 'huggingface', 'hub')],
        ['thumbnails-cache', join(home, '.cache', 'thumbnails')],
        ['vscode-cpptools-cache', join(home, '.cache', 'vscode-cpptools')],
        ['tabnine-models', join(home, '.local', 'share', 'TabNine', 'models')],
        ['helm-repo-cache', join(home, '.cache', 'helm')],
        [
          'firefox-http-caches',
          join(
            home,
            'snap',
            'firefox',
            'common',
            '.cache',
            'mozilla',
            'firefox',
            'abc.default',
            'cache2'
          ),
        ],
      ]);
      for (const dir of expected.values()) {
        writeBlob(join(dir, 'entry.bin'), 8192);
      }
      const tabnineData = join(
        home,
        '.local',
        'share',
        'TabNine',
        'team_learning'
      );
      writeBlob(join(tabnineData, 'data.bin'), 8192);
      age(root, 3 * DAY_MS);

      const report = await scan(
        scanInput(fixtureEnv(root), [], { scanners: ['global'], only: RULES })
      );
      for (const [rule, dir] of expected) {
        const paths = report.items
          .filter((item) => item.rule === rule)
          .flatMap((item) => item.paths);
        expect(paths).toContain(dir);
      }
      expect(
        report.items
          .flatMap((item) => item.paths)
          .some((target) => target.startsWith(tabnineData))
      ).toBe(false);
      expect(
        report.items.find((item) => item.rule === 'huggingface-cache')?.tier
      ).toBe('moderate');
      expect(
        report.items.find((item) => item.rule === 'thumbnails-cache')?.tier
      ).toBe('safe');
    } finally {
      removeRoot(root);
    }
  });
});
