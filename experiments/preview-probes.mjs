// Count expensive process snapshots independently of platform tool latency.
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
  removeRoot,
} from '../tests/helpers/fixtures.js';

const root = tempRoot();
try {
  const env = fixtureEnv(root);
  let processes = 0,
    handles = 0;
  env.processes = () => {
    processes++;
    return Promise.resolve([]);
  };
  env.openPaths = () => {
    handles++;
    return Promise.resolve(new Set());
  };
  for (let i = 0; i < 470; i++) {
    writeBlob(join(root, String(i), '.pytest_cache/data'), 64);
  }
  age(root, 40 * DAY_MS);
  const report = await scan(
    scanInput(env, [root], { scanners: ['projects'], jobs: 1 })
  );
  handles = processes = 0;
  const audit = await clean(report, { env, audit: false, dryRun: true });
  process.stdout.write(
    `${JSON.stringify({
      targets: audit.entries.length,
      processes,
      handles,
      timings: audit.timings,
    })}\n`
  );
} finally {
  removeRoot(root);
}
