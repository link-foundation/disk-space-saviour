# Issue 62 requirements and verification plan

All work lands in PR #63, closing #62, #59, #60 and #61 separately. Read issue bodies,
all comments, native sub-issues, PR conversations, inline comments and reviews.
No extra sub-issues were attached and no PR feedback existed at initial inspection.

## Requirement inventory and chosen solutions

### #59: Bun defaults throughout the repository

1. Explicit Bun default / Node fallback policy in README and CONTRIBUTING, including
   install, tests, build, command tables, examples and when npm is required.
2. Declare Bun package manager and engine; commit primary Bun lockfiles for root
   and example. Retain npm locks intentionally for `npm ci` compatibility and npm
   advisory auditing; validate metadata and frozen installs in CI.
3. Guard requires Bun declaration and primary lock; preserve Deno's runtime lock.
4. Default test, check, tooling and nested example scripts use Bun; explicitly
   named Node fallback test/check/build scripts work without Bun.
5. Example's internal builds, runnable examples, developer hooks and docs Bun first.
6. Default workflows install/run with pinned Bun from one `.bun-version` file;
   keep Node and Deno test legs. Keep Node only for syntax compatibility checks,
   npm OIDC publishing/advisory auditing and Electron's required Node tooling.
7. Release versioning refreshes both primary and fallback lockfiles; release
   smoke tests exercise Bun installation/runtime. Preserve registry publishing.
8. Tests enforce policy and preserve existing cross-platform/runtime behavior.

Alternatives: remove npm locks (breaks reproducible fallback/audits); replace all
Node APIs (unnecessary: Bun supports them). Prefer built-in Bun tooling, existing
Changesets and existing test-anywhere rather than adding dependencies.

### #60: conservative APFS clone accounting

1. Distinct executable inode never proves unique bundle extents, even after updates.
2. All known Chromium code-sign clones are excluded from reclaimable/safe totals
   unless unique allocation can be proven; distinguish uncertainty from proven
   sharing. Retain liveness safeguards and show apparent allocation separately.
3. Apply this across scan, shared report, usage coverage/hints, clean and emergency
   dry-run projections. Revalidation must not restore apparent clone bytes.
4. Host free-space observations compare estimates with actual recovery (#61).
5. Correct rule, README, comments and TypeScript contracts that infer bundle sharing
   or unique copies from an executable inode.
6. Regressions: distinct-inode prepared fixture; installed app missing; executable
   replacement; Darwin cp -c fixture (bounded small data), safe totals, usage,
   real cleanup and emergency dry-run assertions.

Alternatives researched: getattrlist clone IDs/refcounts require volume clone
mapping capability; F_LOG2PHYS_EXT comparisons require native code and do not by
themselves provide a complete deletion-set exclusive-byte count (snapshots and
other references remain). Use issue-author's explicitly permitted conservative
policy instead of asserting an unsupported native measurement. Do not claim
arbitrary APFS/reflink/snapshot extents can be measured by st_blocks/du.

### #61: estimated versus observed cleanup results

1. Qualify aggregate, each entry and each environment whenever any credited bytes
   are estimated, including remove and command actions and mixed measurements.
2. Dry runs consistently say estimated; measured-only results remain unqualified.
3. Capture available space before/after clean using statfs/df on affected filesystems
   (host and reachable container environments); report signed changes, including
   negative deltas, no measurement and zero-change cases.
4. Prefer observed delta in human summary, retain attribution estimates in JSON;
   warn on material discrepancy. Never combine unrelated filesystem observations
   or count the same filesystem twice. Note concurrent activity affects deltas.
5. Preserve emergency's existing goal measurements, label dry-run projections.
6. Update public types/docs; tests cover absent measurement, estimates, measured,
   dry run, mixed command/remove, multi-volume and mismatch/negative cases.

Use built-in fs.statfs and existing environment diskUsage adapters. Libraries such
as check-disk-space and diskusage wrap the same capacity/df information and cannot
solve APFS per-path exclusive allocation, so no additional dependency is needed.

## Work and verification tracking

- [x] Read complete issue hierarchy and initial PR feedback; inspect related PRs.
- [x] Research official Bun, Node, Apple/Chromium sources and relevant components.
- [x] Draft all code, CI, docs, release trigger and regression tests.
- [x] Demonstrate new regressions fail before the relevant fixes.
- [x] Focused Bun/Node checks, formatting/lint, low-cost example build as needed.
- [x] Atomic commits and push only issue-62-cbc09e4a3e3c; current main is an ancestor.
- [ ] Current-SHA CI passes; preserve/download any nonpassing run logs.
- [x] Update PR title/body with complete requirement/evidence inventory and closings.
- [ ] Read complete PR diff; clean working tree; mark ready; wait for review apps
      up to 15 minutes and address every finding with code or evidence.

## Local evidence

- Baseline `8643821`: new clone/accounting regressions fail; `verify-regressions.py`
  restores source in `finally` and leaves the full ignored `before-fix.log`.
- Focused default Bun checks: 70 pass / 1 Darwin-only skip (10 files); final
  policy checks: 120 pass (12 files); accounting/hardlink/targeted checks: 42 pass.
- Node compatibility: 37 pass / 1 Darwin-only skip (4 files).
- Lint, formatting, duplication (5.82%, below 10%), secret scan and frozen root
  and example installs pass. Both npm audit gates have no fixable high/critical
  advisories after patching cross-spawn and tar via overrides.
- Web build succeeds. Playwright with installed Chrome checks the displayed
  command before/after, saves valid PNGs and closes the browser and local server.
- `origin/main` is an ancestor (no pending default-branch commits).
- Implementation commits: `7b1758d` and `5ba2be1`; logs remain ignored locally.

CI investigation: initial Security run 47344230504 at head 5890e0b failed on
cross-spawn 7.0.6 (lines 2097–2100) and example tar 7.5.22 / cross-spawn
(lines 1874–1895). Saved full log in `ci-logs/security-47344230504.log`.
Overrides retain audit enforcement; current-commit CI still must pass.

Self-review regression evidence: `self-review-before.log` reproduces stale final
observations across streamed cleanup, missing container device identification and
missing observations for a real clean with no removals. All three are fixed and
covered in `cleanup-accounting.test.js` (26 focused tests pass, 1 APFS-only skip).
The first baseline is retained across streamed passes; only final after-values
and current per-filesystem attribution are reported. Host baselines are captured
even for no-op real cleans. Container `stat -Lc %d` identifies filesystems using
existing coreutils/BusyBox, without extra dependencies.

Current-SHA CI investigation (`2d2621`, run 47350148672) found three workflow
assertions still expecting Node commands or `bun-version: '1.x'` (Bun Linux log
lines 710, 928 and 1817). They now verify Bun commands and the shared exact pin.
The macOS missing-app fixture found the runner's installed Chrome instead of
its fixture (Deno macOS log line 2319); fixture lookups now exclude that app.
The real macOS `cp -cR` regression already passed (same log line 788).

Bun also exposed an existing deadline race (Bun Linux log line 1167): a command's
deadline timeout could finish before the scan abort timer and report complete.
`scan-deadline.test.js` deterministically fails before the fix (three failures in
`deadline-before.log`). Scoped execution now enforces deadlines, propagates
deadline-limited timeouts and retains partial findings; shorter command-specific
timeouts keep their previous behavior. The four new tests pass, as do both
existing partial-cancellation/budget tests, without increasing any timeout.
Updated workflow/deadline/clone checks pass under Bun, Node and Deno; lint is clean.
Final CI and review outcomes are recorded in PR #63 so tracking-only edits do not
restart the CI matrix.

## CI restart: abandoned macOS packaging

- [x] Re-read #62, native sub-issues #59–#61 and every issue/PR comment and review;
      the requirements above remain the complete scope, with no new findings.
- [x] Fetch main and the PR branch; current main is already included (12 commits
      ahead, zero behind before this fix).
- [x] List latest five runs and verify their timestamps and head `13995b6`.
      Four workflows pass; Example app run `47370823651` fails.
- [x] Preserve the run archive, available job logs and annotations in `ci-logs/`.
      `gh run view --log` cannot return the never-started macOS job's log, so
      download the complete run archive through the Actions API instead.
      Full log lines 187–190 show `desktop-package.result = abandoned`;
      lines 208–211 show the gate correctly exiting 1 for that job.
      Annotation: "The job was not acquired by Runner of type hosted even after
      multiple attempts"; accompanying notices identify macOS ARM64 capacity.
- [x] Choose the explicit `macos-15-intel` pool and build both `--x64 --arm64`
      packages. Preserve native ARM64 runtime/APFS tests, artifact enforcement,
      timeouts and the failure gate. No secret or human action is needed.
      Retrying the same scarce pool already failed repeatedly; treating abandoned
      jobs as successful would conceal missing validation. Existing electron-builder
      supports both architectures without adding dependencies or retry actions.
      Sources: [GitHub runner images](https://github.com/actions/runner-images),
      [electron-builder CLI](https://www.electron.build/cli.html).
- [x] New workflow regression fails before the fix (`desktop-runner-before.log`).
- [x] Focused checks: Bun 84 pass across five suites; Node 30 pass. Workflow
      pins, all five status-gate coverage checks, formatting and ESLint pass.
- [ ] Commit, push, read final PR diff and confirm exact-head CI success.
- [ ] Update final PR evidence, mark ready, wait up to 15 minutes for review apps
      and handle every finding; confirm clean tree and no default-branch drift.

Follow-up verification at `ce818e7`: all four other workflows pass, including
both macOS desktop architectures and the status gate. All six Linux/Windows
runtime tests pass, but all three macOS ARM64 runtime jobs remain unallocated
after more than 17 minutes. Apply the same explicit Intel image to the runtime
matrix and opt-in iOS job, covering every macOS CI runner selection. All nine
OS/runtime combinations and the real native macOS APFS fixture remain enabled;
native macOS execution now uses x64, while Electron packaging covers x64 and
ARM64. Two new configuration regressions fail before this follow-up change
(`macos-matrix-before.log`). The prior intention to retain native ARM64 tests
is superseded by this observed capacity bottleneck, without dropping any OS,
runtime or test suite. Focused validation passes: 86 Bun tests, 32 Node tests,
workflow pin policy, ESLint, formatting and diff checks. Final exact-head
CI/review evidence remains in PR #63.
