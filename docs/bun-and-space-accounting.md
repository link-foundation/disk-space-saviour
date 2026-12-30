# Bun defaults and trustworthy space accounting (#59–#61)

Bun is the default runtime and package manager. Node.js 22.0.0 or newer is the fallback.
The pinned version is in `.bun-version`; `packageManager` agrees with that pin.
Default CI installs use `bun install --frozen-lockfile`, and CI runs the Bun
test suite only, on Linux, macOS and Windows. Node.js and Deno are optional
local fallbacks rather than CI test legs.

## Lockfiles and runtime exceptions

`bun.lock` is the primary lockfile in both the root and universal example. The
initial locks were migrated from the existing npm locks, preserving resolutions.
`package-lock.json` is intentionally retained for reproducible `npm ci` fallback
installs and npm advisory auditing. It is not a second default. After changing
dependencies, run `bun install`, then `npm install --package-lock-only
--ignore-scripts --legacy-peer-deps` in the same project and commit both locks.
CI freezes Bun installs and checks the package-manager declaration; the npm
fallback with `npm ci` is a local option. Release versioning refreshes both
locks. `deno.lock` belongs to Deno and remains committed for local runs.

Use `bun run test` and `bun run check` by default; these are what CI runs. With
Node.js only, use `npm ci`, `npm run test:node`, and `npm run check:node` as
local fallbacks. Example tasks also have `:node` alternatives. The npm-installed
CLI retains its Node shebang so npm's generated Windows and Unix shims work
without Bun. Use `bunx --bun disk-space-saviour scan` or `bun bin/dss.js scan`
for the default Bun runtime.

The `prepare` hook uses Node to bootstrap Git hooks even during an npm-only
fallback install. The installed hook prefers Bun and falls back to local npm tools.

Node remains necessary for npm OIDC trusted publishing and npm lock advisory
checks, the explicit Node syntax/compatibility checks, and Electron/Capacitor
native tooling where the upstream tools require Node. Publishing still targets
the npm registry. Bun runs release orchestration, Changesets and smoke checks;
npm performs registry publishing and refreshes the compatibility lockfile.

Both projects override `cross-spawn` to its patched 7.1 series. The native
example also overrides `tar` to its patched 8 series (Node 22 or newer), fixing
the pre-existing audit failures without disabling advisory checks. Desktop CI
uses Node 24 and validates packaging on Linux, macOS and Windows.

## APFS clones and conservative estimates

A file's inode identifies the file, not its copy-on-write extents. Chromium uses
`clonefile` for bundles and hard-links their main executable, as shown in its
[clone manager](https://github.com/chromium/chromium/blob/main/chrome/browser/mac/code_sign_clone_manager.mm).
Matching executable inodes prove sharing only for that executable; different
inodes, an update, or an absent installed app do not prove exclusive allocation
for the bundle. `du` and `st_blocks` include shared extents.

Known Chromium code-sign clones therefore contribute **zero estimated reclaimable
bytes**, including emergency dry-run projections. They are kept rather than
automatically deleted. The shared section and usage hints display their apparent
allocation and explicitly say that exclusive allocation is unverified. An
installed counterpart is only a display/liveness hint. This deliberately
underestimates old clones that may have some exclusive blocks; it does not claim
to measure general APFS, reflink or snapshot-exclusive allocation.

Apple documents clone IDs and full-clone reference counts via `getattrlist`,
conditioned on volume capabilities:
[API contract](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/getattrlist.2),
[capability definitions](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/attr.h).
These do not expose an exclusive-byte count through portable JavaScript stat
APIs. A native helper using clone IDs or `F_LOG2PHYS_EXT` could improve estimates,
but cannot be substituted with an executable-inode comparison. The issue's
explicitly allowed conservative policy avoids a native compiler/runtime
requirement and remains safe when mapping is unavailable.

## Cleanup attribution versus observed capacity

Per-entry `freedBytes` remains the cleanup attribution. `freedEstimated` is
propagated to aggregate and environment totals and printed on all estimated
values. A per-path size decrease, including command actions, is an estimate:
shared extents and retained blocks can prevent physical recovery. Dry runs say
`Would free … (estimated)` and never claim an observed recovery.

Real clean records available space before the first action and after the last
on each affected filesystem when `statfs` or `df` is available. The final output
shows before, after and the **signed observed change**. A negative change is
preserved. The observed change is the capacity result to use; attributed bytes
explain the items cleaned. Records are deduplicated by device within an
environment and never summed across containers that may share host storage.
Disappeared paths are measured through a surviving ancestor on the same device.
Unavailable measurements do not prevent cleaning and are not invented.

A difference larger than both 16 MiB and 10% of attributed bytes emits a warning.
Concurrent activity, snapshots and deferred filesystem reclamation can affect
the observation, so it is not a per-file attribution measurement. The JSON audit
preserves both numbers in `filesystems`; single-host-filesystem runs also expose
`diskBefore`, `diskAfter`, and `freeBytesDelta`. Emergency continues to use its
existing watched-volume measurements for real goals.

The existing [Node-compatible statfs API](https://nodejs.org/api/fs.html#fsstatfspath-options-callback)
provides block counts; `bavail * bsize` is available space. The existing LocalEnv
and ShellEnv adapters already support statfs/df, so no additional dependency is
needed. Existing components considered:

- [check-disk-space](https://github.com/Alex-D/check-disk-space): portable capacity
  checks for Node, Bun and Deno; overlaps the existing adapters.
- [node-diskusage](https://github.com/jduncanator/node-diskusage): native capacity
  bindings; adds native installation without solving per-path APFS sharing.
- [Bun lockfile migration](https://bun.com/docs/pm/lockfile): built-in migration
  from npm locks and frozen installs, avoiding a separate conversion library.
- Existing Changesets and test-anywhere remain the release/test components.

## Reproduction and verification

`tests/app-clones.test.js` includes a prepared distinct-inode bundle, a missing
installed counterpart, real cleanup, emergency dry-run and usage assertions.
macOS additionally creates an actual bounded `cp -cR` bundle fixture. The old
heuristic credits the different-inode bundle in full; the new policy credits 0.
`tests/cleanup-accounting.test.js` covers remove and command estimates, measured
and mixed totals, dry runs, observed deltas, material differences, multiple
filesystems/containers, unavailable telemetry and disappearing mounts.
`tests/package-manager.test.js` checks the executable Bun-first policy and
intentional fallback lockfiles. The existing CI matrix verifies all runtimes.
