---
'disk-space-saviour': patch
---

Run the CI test matrix on Bun only. Node.js and Deno are removed from the
test matrix so pull requests get faster, more reliable feedback on every
operating system. `npm run test:node` and local `deno test` runs remain
available as optional fallbacks, and the lockfile policy is unchanged. The
guard tests and the testing documentation are updated to match.
