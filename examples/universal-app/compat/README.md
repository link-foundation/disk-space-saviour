# Desktop packaging dependencies

The CI job runs Node.js 24 and installs with the Bun version in the repository.
The overrides in `../package.json` keep electron-builder and electron-winstaller
working with maintained versions of their dependencies.

- ASAR 4 supports modern glob. Node 24 loads its ESM entry point through
  both dynamic import and the CommonJS calls in electron-winstaller.
- Electron rebuild requests node-gyp 12. The pinned node-gyp 13 installer
  supports the tar 8 stream API and drains the response for checksum verification.
- Only temp 0.9.4 receives the private cleanup adapter. It uses literal paths,
  synchronous and callback APIs, and a bounded retry count. The adapter uses
  Node's recursive file removal functions. It rejects unsupported options.

Run `node --pending-deprecation --throw-deprecation scripts/check-desktop-compat.mjs`
from the repository root after installing the example. It exercises the installed
ASAR and temp consumers. Linux and macOS also install a tiny header fixture
from disk and from a loopback server. The focused tests in
`tests/temp-cleanup.test.js` cover literal paths, symlinks and option validation.
Remove each override once the corresponding consumer uses a compatible dependency.
