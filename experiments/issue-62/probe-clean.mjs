import {
  fixtureEnv,
  scanInput,
  tempRoot,
  writeBlob,
  removeRoot,
} from '../../tests/helpers/fixtures.js';
import { scan } from '../../src/scan.js';
import { clean } from '../../src/clean.js';
import { join } from 'node:path';
const root = tempRoot();
try {
  writeBlob(join(root, 'home/.npm/_cacache/blob'), 65536);
  const env = fixtureEnv(root);
  const report = await scan(scanInput(env, [], { scanners: ['global'] }));
  console.log(report.items.map(({ rule, blockers }) => ({ rule, blockers })));
  const audit = await clean(report, { env, docker: false, audit: false });
  console.log(audit.entries);
} finally {
  removeRoot(root);
}
