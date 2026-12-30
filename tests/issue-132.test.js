import { expect } from 'test-anywhere';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { scan } from '../src/scan.js';
import { protectedStorage } from '../src/rules/agent-storage.js';
import { MAC_STORAGE_RULES } from '../src/rules/mac-storage.js';
import {
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
} from './helpers/fixtures.js';
import { itUnless, sandboxed } from './helpers/skip.js';

itUnless(sandboxed)(
  'recognizes protected macOS artifacts separately in full and safe-only coverage',
  async () => {
    const root = tempRoot();
    const env = fixtureEnv(root);
    const library = join(root, 'home', 'Library');
    const sdk = 'Application Support/Code/agent-host/sdk-cache/provider';
    const pack = 'Caches/tree-sitter-language-pack/1';
    const music = 'Caches/com.apple.Music';
    const paths = [
      `${sdk}/1.0`,
      `${sdk}/2.0`,
      `${sdk}/3.0`,
      `${pack}/bundles`,
      `${pack}/lib`,
      `${pack}/lock`,
      `${music}/MusicUIArtworkCache`,
      'Application Support/Caches/notion-updater/pending',
    ];
    for (const path of [...paths, `${music}/SubscriptionPlayCache`]) {
      writeBlob(join(library, path, 'data'));
      expect(
        protectedStorage({ paths: [join(library, path, 'node_modules')] })
      ).toBeTruthy();
    }
    writeFileSync(join(library, sdk, 'pinned'), '2.0');
    env.processes = async () => [
      { name: 'Notion', pid: 4343, command: 'Notion' },
    ];
    const options = scanInput(env, [], {
      only: MAC_STORAGE_RULES.map((r) => r.id),
    });
    const report = await scan(options);
    expect(report.items.length).toBe(paths.length);
    expect(
      report.items.every(
        (i) => i.action.type === 'none' && i.blockers.length > 0
      )
    ).toBe(true);
    const descriptions = report.items.map((i) => i.description).join();
    for (const label of [
      'older',
      'pinned',
      'latest',
      'bundle',
      'library',
      'lock',
      'pending',
      'artwork',
    ]) {
      expect(descriptions).toContain(label);
    }
    const safe = await scan({ ...options, safeOnly: true });
    expect(safe.items.length).toBe(0);
    expect(
      safe.environments[0].scope.recognized.map((i) => i.path).sort()
    ).toEqual(paths.map((p) => join(library, p)).sort());
  }
);
