# Requirements

The complete requirements audit of disk-space-saviour, traced to the entire repository history: every issue (#1–#82), the pull requests that closed them (#2–#94), the changelog, the README, the docs, and the release tags.

Each requirement below is stated as the source issue described it, with its honest delivery status. A requirement is **delivered** when the merged pull request that closed its issue landed the change in a released version; the current release is v0.37.0. Planned and deferred requirements are not allowed: `scripts/check-requirements.mjs` (the CI gate) fails the build if any requirement is anything other than `delivered`, or if the audited set is incomplete.

The gate reads the `- Status:` line of every `### REQ-` block and the pinned requirement count below. Edit a status to anything but `delivered` and the build goes red until the requirement is delivered or the audit is honestly re-scoped.

Audited requirements: **54**.

---

### REQ-001 · Issue #1 · Safe, recursive disk space reclamation: top 20 language caches, forgotten build/dependency dirs, and Docker (including Docker-in-Docker)

- Status: delivered
- Delivered by: PR #2 (merged 2026-09-26)

- Build `disk-space-saviour`: a CLI and library that **safely** reclaims disk space on developer machines and CI/agent hosts, including an emergency mode for when a disk is nearly full.
- It must understand the caches and build outputs of the top 20 programming ecosystems, find forgotten per-project junk such as `node_modules` and `target/` in git repositories, and **recurse into Docker**: containers (running and stopped), images, build cache, volumes, and Docker-in-Docker daemons nested inside containers.
- At every level it must apply the same rules.
- This tool should do that in one command.
- The tool should automate each step:
- Check for active builds (`pgrep -x cargo`) and file mtimes before touching anything live.
- For stopped containers: `docker cp` out `.git` (and the working tree minus build dirs) → verify `git status` is clean and `git log --branches --not --remotes` is empty → save `docker logs`. **Only then, and only with explicit operator confirmation**, `docker rm`. (In the incident this was done _without_ asking, which was a mistake: a stopped container may belong to a task someone intends to resume or inspect. The tool must not repeat that.)
- The running task container was **never stopped**: pruning happened inside it via `docker exec`, and the task kept building uninterrupted (40 min later `deps/` had regrown from 1.8 GB to 3.6 GB with fresh artifacts only).
- **Only regenerable data** by default: caches, build outputs, installed deps restorable from a lockfile. Never source files, never git objects, never volumes with user data unless explicitly opted in.
- **Liveness checks**: skip or defer anything a running process is using (open files via `/proc/*/fd`, running `cargo`/`gradle`/`npm`, recent mtime window). Never delete the newest artifact generation.
- **Stopped containers**: never removed automatically. Inspect their filesystem without starting them (`docker cp`, or `docker export` streamed). Find git workspaces and verify they are clean and pushed, and show the owning session (e.g. `$ --status <session>`). Save `docker logs` to a backup dir. `docker rm` only with explicit confirmation (`--remove-stopped-containers` or an interactive yes). Refuse if anything is unsaved.
- **Running containers**: **never stop, kill, restart or remove them.** `docker exec` into them and run the same ecosystem scanners inside (the tool can be copied in as a static binary, or the scanner can run via shell/`find` so it works with nothing installed). Apply liveness checks against processes _inside_ the container.
- **Images**: report which layers hold caches (for example `docker history`, or analyzing image tar layers) so image authors can fix Dockerfiles (`--mount=type=cache`, `rm -rf` in the same layer). Report only; never modify images.
- Handle the containerd snapshotter and `fuse-overlayfs` (where `GraphDriver` is `null` and the upper dir is not reachable from the host). Operate only through the Docker API/CLI.
- `scan` never deletes anything, and its size estimates match `du` within 5%.
- All 20 ecosystems plus the "other" list are covered, each with a unit test on a synthetic fixture tree.
- Rust stale-hash pruning is implemented and tested: the newest hash per crate is kept, and files within the mtime window are skipped.
- Running containers are never stopped, killed, restarted or removed. Stopped containers are never removed without explicit confirmation.
- A git safety check blocks deletion of workspaces or containers with uncommitted changes, unpushed commits, or stashes.
- Docker: containers are handled while running, stopped, and nested (dind depth ≥ 2), with an integration test in CI using dind.
- Emergency mode reaches the target and stops.
- A JSON audit log is written for every run.
- Works on Linux and macOS; Windows paths for the main ecosystems are a stretch goal.
- So the rules for Docker should be:
- **Never stop, kill, restart, or remove a running container.** All reclamation in running containers happens _inside_ them via `docker exec`, touching only regenerable data. This includes nested Docker-in-Docker containers, reached recursively through the inner daemon.
- always keep the newest generation of every artifact (for Rust: the newest `<crate>-<hash>` per crate in `deps/`), and delete only older generations untouched for longer than a window (default 1 h);
- prefer pruning _superseded_ artifacts over wiping whole build directories, so the running task doesn't lose incremental build state.
- **Removing a stopped container is never automatic by default.** A stopped container may still belong to a task that someone intends to resume or inspect, and a stopped container can easily be mistaken for a live task. Default behavior:
- report it with its size, git state (clean or dirty, pushed or unpushed), and the owning session, e.g. from `$ --status <session>`;
- always save `docker logs` first.
- Report per container what was freed and what was left, so the operator can decide on anything beyond the safe tier.
- Emergency mode should follow the same order: inside-container pruning and host caches first.
- The git safety check (uncommitted changes, unpushed commits, stashes) must run **whenever a container would be removed, whatever its exit code or `keepContainer*` flags say**. Never trust "exit 0" as a sign that work is saved.
- Emergency mode must not escalate to removing such containers even with `--tier aggressive`. That requires an explicit per-container override.

### REQ-002 · Issue #3 · Review of v0.11.30: host code execution during scan (git config from containers), unsaved work deletable (detached HEAD, untouched .git, solver leftovers), liveness gaps, unsafe rules

- Status: delivered
- Delivered by: PR #4 (merged 2026-09-26)

- dry run really is dry (`clean.js:156`), and `--yes` is required for deletions
- the Rust stale-hash logic always keeps the newest hash and is re-derived at clean time
- **Fix:** run git **inside** the container (the same trust domain), or after copying remove `.git/config`, `.git/hooks`, `.git/info/attributes` and `.gitattributes` from the copy.
- **Fix:** use `git log HEAD --branches --not --remotes` (plus `--all`-style reachability minus remotes), and block when any command fails.
- **Fix:** for every changed path, walk up to the nearest `.git`.
- The host's `/proc/<pid>/cwd` and fd links for processes inside containers show container paths (`/app/...`), so they never match the host path (`scan.js:41-48`, `liveness.js`).
- **Fix:** collect `Mounts[].Source` of running containers and block host items inside those sources.
- **M1. Emergency mode watches the wrong volume and can overshoot.** It watches only `/` by default (`emergency.js:79-80`). Deleting items on `/home` or `/var/lib/docker` never changes free space on `/`, so it runs through every tier up to aggressive. The same happens when deleting frees nothing (hard links, e.g. the pnpm store), because each tier is judged only by free space afterwards.
- **M2. Emergency approval can cover more than the plan shown.** The dry-run plan double-counts across tiers: the Rust superseded-artifacts item appears in safe and its whole `target/` again in moderate (`emergency.js:108,119`). After the user says yes, the real run (`cli.js:617-624`) reads actual free space and keeps going into tiers the user never saw.
- **M5. A saved report is trusted as-is** (`clean.js:141-160, 243`, `cli.js:228-248`). Paths, tier, blockers and native `argv` are never re-checked against the rules, so an edited or stale report is effectively a delete script. `assertAllowed` lets `image rm -f`, `volume rm -f`, `image prune -a`, `rm -fv` and `--force=true` through, and applies only when `argv[0] === 'docker'`.
- **L2. Excluded dependency folder names hide untracked work.** `containers.js:446-458` leaves out `*/target`, `*/venv` and similar at any depth when copying a repo, so untracked, non-ignored work under such names never reaches `git status`.

### REQ-003 · Issue #5 · Regression: superseded Rust artifact pruning disconnected by #4; plus unsupported practices (prune leaf artifacts while cargo runs, post-clean task health check, protect investigation containers, per-image consent)

- Status: delivered
- Delivered by: PR #6 (merged 2026-09-27)

- Please restore it with a regression test that fails if the rule is ever disconnected again (e.g.
- A busy check on the whole item would never have reclaimed anything there.
- **Idle incremental session dirs:** `debug/incremental/<crate>-<hash>` whose newest file is older than 3 h (84 dirs, 4.2 GiB). This is a pure compiler cache: rustc recompiles if it's missing, and it never breaks a build.
- **Never touch while cargo runs:** `.rlib`, `.rmeta`, `.so`/`.dylib`/`.a`, `build/*` outputs and `.fingerprint`. An in-flight cargo run may already have decided those are fresh, and different feature sets (e.g. `cargo build --example X` next to `cargo test --all-features`) use different hashes of the same crate at the same time.
- After cleaning inside a running container, the operator checked that the main processes were still alive (`solve`, `claude`, the `cargo` runs) and that builds went on.
- `dss clean` should do this itself and record it in the audit log:
- snapshot the PIDs and start times of the container's long-running processes (PID 1, and agents such as `claude`/`codex`, build tools) before deleting;
- re-check them after each batch;
- stop cleaning that container immediately and report if any disappeared.
- This turns "don't kill running tasks" from a promise into something that's checked.
- Treat containers that the runner marked as kept for investigation (OOM or failure) as **protected** by default. List them in the report, but never plan them for removal unless the operator names them one by one (e.g. `--remove-container <id>`).
- Please make sure unused tagged images are never removed by tier alone, emergency mode included, but only by explicit per-image consent (e.g.
- The report should include the image's size, creation date and "last used by", when known.
- The `cargo-superseded` rule is restored and covered by a scan-level regression test.
- Leaf-only Rust pruning works while cargo is running, and library artifacts are never touched then (fixture test with a fake running `cargo` process).
- `dss clean` verifies that long-running container processes survive, and aborts and reports otherwise.
- Stopped containers show their owning session and are protected when kept for investigation.
- Unused images and investigation containers are removed only with per-object consent.

### REQ-004 · Issue #7 · Re-verification after #6: fixes confirmed, but nothing is released (release job fails on deleted changesets, npm 404) + minor report issues

- Status: delivered
- Delivered by: PR #10 (merged 2026-10-03)

- **Fix:** `git diff --cached --name-only --diff-filter=d`.
- Add a regression test here too, then cut the first release and check that `npx disk-space-saviour scan` works from npm.
- **Odd session label.** The container dss runs in is shown as `hive-mind (72bb628de355) running, …, session 1`, but it has no hive-mind session. The label seems to come from a mis-parsed env or label. It should be omitted when unknown.

### REQ-005 · Issue #14 · v0.13.1 on hive-mind DinD host: in-container cleaning blocked by liveness probe, bun/npm false positives, image-layer caches counted as reclaimable, opam migration, missed 2+ GiB (start-command logs, old Claude/Copilot versions)

- Status: delivered
- Delivered by: PR #15 (merged 2026-10-08)

- Most of the problems below are false positives that block items for good, or sizes that cannot be freed.
- All 20+ items in every running DinD container (npm, bun, deno, cargo and Homebrew caches, `cargo-superseded`, ...) carry this blocker, so `dss docker clean --recursive` can never free anything there.
- Cause: `OPEN_PATHS_SCRIPT` in `src/env/shell.js` sets `failed=1` as soon as one process's `/proc/<pid>/fd` cannot be listed, or one `cwd`, `exe` or fd link cannot be read.
- So in a standard DinD agent container the probe can never succeed.
- Keep the probe per process. Fail closed only when an _unreadable_ process could plausibly touch the item: same uid as the path owner, or a `cwd` it cannot read. Root daemons like `dockerd` and `containerd` do not hold `~/.npm/_cacache` open.
- On an agent host the npm cache can therefore never be cleaned.
- dss should never invoke a tool that may migrate the root.
- With a partial-failure error in `errors[]`, the exit code should not be 0, or at least the text output should say the Docker scan was incomplete.
- `dss docker scan --recursive` printed `Reclaimable (cumulative): safe 1.3 GiB`.
- A dry run right after, `dss docker clean --recursive --tier safe`, printed `Would free 0 B`.
- The scan audit log (`dss-scan-*.json`) contains only env ids under `report.environments` (arrays of strings) and no items, so the difference cannot be explained from the audit log.
- Suggestions: store the items, or at least their ids and blockers, in the scan audit log, and make the "Reclaimable" line exclude items that are blocked at scan time.
- Image `start-command-resume/<session>:1` has **4.4 GB unique size**. It is used only by stopped container `...-resume-1` (exit 127, 573 kB), which falls under `--min-size` and is not listed. The image appears only in "hint" lines. Removing that container would free 4.4 GB, but dss never shows that link. Suggestion: attribute an image's unique size to the stopped container that is its only user (or list such images under "needs explicit consent").
- Get sizes per container, best-effort (`docker inspect --size <id>`), with retry. A size failure should become `size unknown` on that one item, not drop the whole Docker scan.
- Run the git check in `scan` as well, at least for stopped containers below a size limit, or behind `--git`. Report `dirty N / untracked M / unpushed K` per repository.

### REQ-006 · Issue #17 · Safe tier deletes the npx cache under running processes, including dss itself, and the run aborts silently

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- Run `npx -y disk-space-saviour@latest clean ~ /private/tmp --tier safe --yes`. dss itself then runs from `~/.npm/_npx/be59a9a24d743054/node_modules/.bin/dss`.
- After that entry the run recorded nothing more: 17 entries of the 28 planned, and `finishedAt` is `null`. The remaining safe items (Homebrew cache, VS Code `CachedData`, Yandex caches, pip, composer, rust-script, the Docker build cache, the node compile cache) were never processed.
- dss never deletes the package it is running from. If it does, it reports the failure instead of exiting silently, and the audit log records the abort.
- The busy check should read process executables and open files (`lsof +D` or `/proc/*/exe`), not only process names. The npx rule's busy list names `npx`, but the processes here run as `node …/_npx/<hash>/…`.
- Removal should go per entry: remove `_npx/<hash>` directories that are idle, rather than the whole `_npx` root.

### REQ-007 · Issue #18 · Clear every safe cache by default: Telegram, Chrome/Safari/Electron caches on macOS, agent scratch dirs, node_modules defaults, Playwright tiering

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- The owner's goal for disk-space-saviour is that everything safe to clear is clearable **by default**: caches, `node_modules` and similar files across the whole system, Playwright caches (but never their data directories), browser caches, Telegram's cache and other application caches.
- The MCP profile directories (`~/Library/Caches/ms-playwright/mcp-chrome-*`, user data) must never be touched.
- npm `latest` is 0.13.1, but `main` is 0.14.0, so `npx disk-space-saviour@latest` does not run the newest fixes. Please publish, or make the release job fail loudly when the publish fails (compare #7).

### REQ-008 · Issue #19 · 0.14.0 unreleased: npm still ships 0.13.1, where in-container liveness blocks every item and opam-download-cache fails (#14 fixes not published)

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- Fix the failing Deno metadata test (`tests/package-metadata.test.js:26`, "names the repository the release workflow publishes from") and publish 0.14.0, so npm `latest` stops shipping the buggy 0.13.1.
- Ensure the released build carries the in-container liveness fix: 0.13.1's `ShellEnv.openPaths()` runs `OPEN_PATHS_SCRIPT` only as the exec user and exits 1 on unreadable root pids (`sudo`, `dockerd`, `containerd`), so `LivenessProbe.refresh()` sets `probeError` and `busyReason()` blocks every candidate (~35 GiB of safe-tier items freed 0 B inside the DinD containers). The corrected behaviour probes with `docker exec --privileged --user 0` (probeError=false, 50-53 open paths observed, bun-cache not busy).
- Make the opam rule fail safe: the native `opam clean --download-cache` rule exits 10 (an irreversible layout migration from opam 2.2 to 2.6) and `#command()` marks the item failed with no fallback; as defense in depth, whenever a native cache command exits non-zero on a rule that has `paths`, fall back to the guarded directory removal.
- (Minor, unconfirmed) Container selection by a name prefix (`--container 175ff931`) matched nothing and scanned only the host; the short container ID worked, so selection should match the identifier it is given.

### REQ-009 · Issue #21 · Measuring container writable layers re-runs docker diff for every measurement: 24 diffs took 2,022 s of a 2,538 s dry run

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- Prefer cheaper sources where available: `ctr snapshots usage`, or measuring inside the container with `du -x` on paths known to be in the upper layer.
- Do **not** parallelise `docker diff`. Concurrent diffs are what OOM-killed the host dockerd in the related incident. Make concurrency explicit, default 1, and guard it with available host memory.
- Show progress (`measuring container 2/4 …`) so a long measurement is not mistaken for a hang.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-010 · Issue #22 · Tests and --no-docker still run real docker diff on the container dss runs in; 22 concurrent diffs OOM-killed the host dockerd and every container

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- [`scan()`](https://github.com/link-foundation/disk-space-saviour/blob/505941e8d1dd041c428f76a3f7b47c31a2f9eef5/src/scan.js#L344-L349) always calls `configureContainerHost(env, await selfContainerIds(env))`, whatever `--no-docker`/`docker: false` says. [`selfContainerIds`](https://github.com/link-foundation/disk-space-saviour/blob/505941e8d1dd041c428f76a3f7b47c31a2f9eef5/src/scan.js#L203) reads `/proc/self/cgroup` and `mountinfo` through `env.readText`.
- [`tests/emergency.test.js`](https://github.com/link-foundation/disk-space-saviour/blob/505941e8d1dd041c428f76a3f7b47c31a2f9eef5/tests/emergency.test.js#L60) temp roots are not always removed.
- Tests must be hermetic: `FixtureEnv` should answer `/proc/self/*` itself (no container), and a guard test should fail if any test spawns `docker`.
- Share one `WritableLayer` per container ID per process, and never run more than one `docker diff` at a time against a daemon.
- Remove every test temp root in `after`/`finally`.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-011 · Issue #23 · Host scan crosses mount points into /tmp/containerd-mount\* container image mounts and offers their files as safe host items

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- Do not cross mount points while searching (`st_dev` check, like `find -xdev`), except for roots the user listed explicitly.
- Always skip container runtime mounts (`/tmp/containerd-mount*`, `/var/lib/docker`, `/var/lib/containerd`, `/run/containerd`, overlay mounts from `/proc/self/mountinfo`). Container contents are only handled through the Docker path.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-012 · Issue #24 · --exclude with a full-path glob never matches (only basenames are globbed), and excluded trees are still walked

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- `--exclude` with a full-path glob never matches, although the help text says `--exclude PATH|GLOB  never touch matching paths`.
- All runs were `scan --no-docker --json --tier moderate` (never deletes) with `DOCKER_HOST=unix:///nonexistent.sock` (#22).
- A pattern containing `/` can therefore never match, and a basename-only glob such as `containerd-mount*` would not match either, because the item basename is `node_modules`.
- Add tests: `/tmp/foo*`, `/tmp/foo*/**`, `foo*`, and a literal directory, each against a nested item path.
- Related: #23 (the host scan should not cross into those mounts at all; `--exclude` is the user's workaround and it does not work).
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-013 · Issue #25 · In-container scan as non-root: one unreadable root process (DinD dockerd/sudo) blocks every item with "cannot verify process and open-file activity: EACCES"

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- When dss runs as a non-root user in a container that also has **any** root process it cannot inspect (here the DinD inner `dockerd`, `containerd` and `sudo`), **every** item is blocked:
- All runs were `scan --no-docker --json --tier moderate` (never deletes) with `DOCKER_HOST=unix:///nonexistent.sock` (#22).
- `openPaths()` then sets `probeDiagnostic`, and `liveness.js` blocks every item with "cannot verify".
- Try the existing privileged inspection (`sudo -n`, as in `env/shell.js`) in the local environment too, before giving up.
- Test: a fixture with one unreadable pid must leave unrelated items unblocked.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-014 · Issue #26 · In-container scan still counts image-layer bytes as reclaimable: 13.79 GiB "safe" in a container whose writable layer is 345 MiB (#14 item 4)

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- All runs were `scan --no-docker --json --tier moderate` (never deletes) with `DOCKER_HOST=unix:///nonexistent.sock` (#22).
- Test: an overlay fixture where the lower layer holds a cache dir must report 0 B freeable for it.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-015 · Issue #27 · Address all 9 open issues in link-foundation/disk-space-saviour

- Status: delivered
- Delivered by: PR #28 (merged 2026-10-09)

- Native sub-issues and the complete closing-reference block below jointly define the required scope.
- Open issues found in the repository: 9
- Issues requested in this single pull request: 9
- Issues selected for native sub-issue attachment: 9
- GitHub sub-issue limit per parent issue: 100
- #17 Safe tier deletes the npx cache under running processes, including dss itself, and the run aborts silently — opened 2026-10-08
- #18 Clear every safe cache by default: Telegram, Chrome/Safari/Electron caches on macOS, agent scratch dirs, node_modules defaults, Playwright tiering — opened 2026-10-08
- #19 0.14.0 unreleased: npm still ships 0.13.1, where in-container liveness blocks every item and opam-download-cache fails (#14 fixes not published) — opened 2026-10-09
- #21 Measuring container writable layers re-runs docker diff for every measurement: 24 diffs took 2,022 s of a 2,538 s dry run — opened 2026-10-09
- #22 Tests and --no-docker still run real docker diff on the container dss runs in; 22 concurrent diffs OOM-killed the host dockerd and every container — opened 2026-10-09
- #23 Host scan crosses mount points into /tmp/containerd-mount\* container image mounts and offers their files as safe host items — opened 2026-10-09
- #24 --exclude with a full-path glob never matches (only basenames are globbed), and excluded trees are still walked — opened 2026-10-09
- #25 In-container scan as non-root: one unreadable root process (DinD dockerd/sudo) blocks every item with "cannot verify process and open-file activity: EACCES" — opened 2026-10-09
- #26 In-container scan still counts image-layer bytes as reclaimable: 13.79 GiB "safe" in a container whose writable layer is 345 MiB (#14 item 4) — opened 2026-10-09
- Read every issue listed above (including its comments) and fully implement what it asks for.
- Do all of the work in this single pull request. Do not defer any listed issue to a follow-up pull request.
- The pull request description **must** close this issue and **every** issue listed above, so that merging the pull request closes all of them at once.
- GitHub requires the full closing syntax for each issue: one keyword per issue. `Fixes #1, #2` only closes `#1`. Use the block below verbatim (plus `Fixes #<this issue>` for this issue).
- If an issue turns out to be already resolved or not reproducible, say so explicitly in the pull request description — but still keep its closing reference so it is closed on merge.

### REQ-016 · Issue #29 · Check for all false positives, false negatives, warnings and errors in CI/CD and fix them all

- Status: delivered
- Delivered by: PR #30 (merged 2026-10-09)

- Use all the best practices from CI/CD templates (check full file tree to compare for all GitHub workflow and CI/CD scripts file), if the same issue is found in template report issue also in templates:
- We should compare all files, so we don't have more CI/CD errors in the future and reuse all the best practices from these templates.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-017 · Issue #31 · Check for all false positives, false negatives, warnings and errors in CI/CD and fix them all

- Status: delivered
- Delivered by: PR #32 (merged 2026-10-10)

- Use all the best practices from CI/CD templates (check full file tree to compare for all GitHub workflow and CI/CD scripts file), if the same issue is found in template report issue also in templates:
- We should compare all files, so we don't have more CI/CD errors in the future and reuse all the best practices from these templates.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-018 · Issue #33 · Recursive docker scan runs one docker exec per path (2,361 readlink -f in one container) and does not finish in 43 min on Rust task containers

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- A guard sampling every 2 s saw **0** concurrent `docker diff`, dockerd RSS max 110 MB, and MemAvailable never below 8.2 GB.
- Never walk below a known build-output root per file. `cargo-superseded` can list `target/*/.fingerprint` and `deps` in **one** `find … -printf` and do the grouping in JS.
- Add a per-environment time budget and a progress line (`container X: N/M items, elapsed`), and report "scan incomplete" for that environment instead of running indefinitely.
- Test: a fake executor that counts exec calls. Scanning a fixture `target/` with 1,000 fingerprints must use O(1) execs, not O(n).
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-019 · Issue #34 · dss scan ignores SIGTERM/SIGINT: Ctrl-C and timeout cannot stop it, only SIGKILL, and no partial report is written

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- The scan path (`scan.js`, scanners, docker executor) never checks it, and running child processes are not killed.
- Check `options.signal` in the scan loop (between environments, scanners and items), and pass it to every `spawn`/`execFile` (`{ signal }`) so in-flight `docker exec`/`find` children are killed.
- If a second signal arrives, or the scan has not stopped within about 5 s, exit immediately: `process.once` handlers that only flip a flag must not make the process unkillable.
- Test: start a scan on a fixture with a slow fake executor, send SIGTERM, and expect an exit within a few seconds with a partial report.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-020 · Issue #35 · No working way to clean running containers on the containerd image store: in-container clean skips everything (size unknown), host mode needs GraphDriver.UpperDir which is null

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- **Delete inside the container** (so overlayfs records whiteouts correctly), with the exact path list of a fresh `scan --only cargo-superseded --only cargo-superseded-leaf` (liveness re-evaluated; the 2 items marked `busy: cargo is running` were left out): `docker cp list; docker exec -u 0 <c> sh -c 'xargs -0 rm -rf -- < list'` → the 724 writable layer went **22 GB → 15 GB**, host free **95 → 102 GB**, and the task kept running (its Codex rollout was written 1 s after the cleanup).
- Alternatively, let the in-container run accept a writable-layer map from the outer run (`--layer-map FILE`: path → upper bytes), so `clean` there no longer has to skip on `sizeUnknown`.
- Report the layer source per environment (`upperdir via mountinfo`, `GraphDriver`, `unknown`) in the JSON and the summary.
- Tests: a fake `docker inspect` with `GraphDriver: null` plus a mountinfo fixture with `upperdir=` must give known sizes, and an image-only cache must report 0 B and not be deleted.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-021 · Issue #36 · Missing cache rules on the box toolchain image: perlbrew build/dists, sdkman tmp/archives, nvm .cache, cargo-semver-checks cache, Ruby gem caches; go-mod-cache ignores GOMODCACHE

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- **`go-mod-cache` is hard-coded to `~/go/pkg/mod`**, but the image sets `GOPATH=/home/box/.go/path`, so `go env GOMODCACHE` → `/home/box/.go/path/pkg/mod`. Any module downloads there are never found. `GOCACHE` happens to match the default `~/.cache/go-build`. The same applies to every tool whose cache location is configurable: `npm config get cache`, `pip cache dir`, `yarn cache dir`, `pnpm store path`, `cargo` (`CARGO_HOME`), `RUSTUP_HOME`, `GRADLE_USER_HOME`, `DENO_DIR`, `BUN_INSTALL_CACHE_DIR`, `XDG_CACHE_HOME`.
- Add the rules above, each with a `busy` process list (`perlbrew`, `sdk`, `nvm`/`node`, `cargo-semver-checks`, `gem`/`bundle`) and the native command where one exists.
- Add a fixture test per rule, and one "configured location" test (for example `GOMODCACHE` outside `~/go`).
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-022 · Issue #37 · Host clean is stopped by the task-health watcher when an agent process in a container exits (watches all PID namespaces)

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- Running `dss clean` **on a Docker host**, the task-health watcher stops the whole host cleanup when an agent process **inside a container** exits, although host cache deletions cannot affect it:
- Removing `/root/.npm/_cacache` on the host cannot touch it.
- On an agent host where task containers start and finish all the time, this means host cleanup almost always stops after the first item.
- Test: a fixture process in another mount namespace exiting during a host clean must not stop it, while a host-namespace `cargo` exiting still must.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-023 · Issue #38 · Liveness probe still blocks every item in containers: unreadable process of another uid (no CAP_SYS_PTRACE / root daemons in DinD); blocked bytes reported as 0

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- The reason is always the same: some process of another uid can't be inspected.
- Print a single environment-level warning instead of a bare blocker on every item. For example: "liveness: 1 process unreadable (bash pid 1 uid 1001); run as uid 1001 or with CAP_SYS_PTRACE".
- Report the size of blocked items, so "blocked" bytes are visible.
- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-024 · Issue #39 · dss scan loses its whole report when the audit log cannot be written (EACCES on a root-owned state dir)

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- We need to download all logs and data related about the issue to this repository, make sure we compile that data to `./docs/case-studies/issue-{id}` folder, and use it to do deep case study analysis (also make sure to search online for additional facts and data), in which we will reconstruct timeline/sequence of events, list of each and all requirements from the issue, find root causes of the each problem, and propose possible solutions and solution plans for each requirement (we should also check known existing components/libraries, that solve similar problem or can help in solutions).
- If issue related to any other repository/project, where we can report issues on GitHub, please do so.
- Each issue must contain reproducible examples, workarounds and suggestions for fix the issue in code.
- Also double check to fully apply requirements to entire codebase, so if we have issue in multiple places, it should be fixed in all them.
- Please plan and execute everything in this single pull request, you have unlimited time and context, as context auto-compacts and you can continue indefinitely, until it is each and every requirement fully addressed, and everything is totally done.

### REQ-025 · Issue #40 · Address all 7 open issues in link-foundation/disk-space-saviour

- Status: delivered
- Delivered by: PR #41 (merged 2026-10-10)

- Native sub-issues and the complete closing-reference block below jointly define the required scope.
- Open issues found in the repository: 7
- Issues requested in this single pull request: 7
- Issues selected for native sub-issue attachment: 7
- GitHub sub-issue limit per parent issue: 100
- #33 Recursive docker scan runs one docker exec per path (2,361 readlink -f in one container) and does not finish in 43 min on Rust task containers — opened 2026-10-09
- #34 dss scan ignores SIGTERM/SIGINT: Ctrl-C and timeout cannot stop it, only SIGKILL, and no partial report is written — opened 2026-10-09
- #35 No working way to clean running containers on the containerd image store: in-container clean skips everything (size unknown), host mode needs GraphDriver.UpperDir which is null — opened 2026-10-09
- #36 Missing cache rules on the box toolchain image: perlbrew build/dists, sdkman tmp/archives, nvm .cache, cargo-semver-checks cache, Ruby gem caches; go-mod-cache ignores GOMODCACHE — opened 2026-10-09
- #37 Host clean is stopped by the task-health watcher when an agent process in a container exits (watches all PID namespaces) — opened 2026-10-09
- #38 Liveness probe still blocks every item in containers: unreadable process of another uid (no CAP_SYS_PTRACE / root daemons in DinD); blocked bytes reported as 0 — opened 2026-10-10
- #39 dss scan loses its whole report when the audit log cannot be written (EACCES on a root-owned state dir) — opened 2026-10-10
- Read every issue listed above (including its comments) and fully implement what it asks for.
- Do all of the work in this single pull request. Do not defer any listed issue to a follow-up pull request.
- The pull request description **must** close this issue and **every** issue listed above, so that merging the pull request closes all of them at once.
- GitHub requires the full closing syntax for each issue: one keyword per issue. `Fixes #1, #2` only closes `#1`. Use the block below verbatim (plus `Fixes #<this issue>` for this issue).
- If an issue turns out to be already resolved or not reproducible, say so explicitly in the pull request description — but still keep its closing reference so it is closed on merge.

### REQ-026 · Issue #42 · Speed: a cleanup took ~13 min of scanning (548 s scan, clean rescans 445 s); reuse scans, stream global caches first, cheaper walk, cached sizes, persistent index; report swap

- Status: delivered
- Delivered by: PR #43 (merged 2026-10-11)

- Keep the last scan (the audit JSON already has every item) and let `clean` reuse it when it is recent (for example under 30 minutes, or `--from <audit.json>`), re-checking only the planned items right before deleting each one (liveness, Git state, size).
- Run those rules first and stream their results, so `clean`/`emergency` can delete them while the project walk is still running.
- `emergency --free 20G` should stop scanning as soon as the goal is reachable from what was already found.
- Stop descending into a directory once it matched a rule (`node_modules`, `target`, `vendor`, `.venv`), and never descend into `.git` objects.
- Use the platform index to find candidates, for example `mdfind 'kMDItemFSName == "node_modules"'` on macOS and `locate` or `plocate` on Linux. Verify each hit, and fall back to the walk where the index is off.
- Store discovered project roots and rule matches with their directory mtimes in `~/.local/state/disk-space-saviour/index`.
- A 2-minute budget that always ends "incomplete" (and so blocks everything) is the wrong default. With 1–5 in place, 2 minutes should be enough. Until then, the budget should cover the slowest phase, or `clean` should act on the parts that did finish (global caches are independent of the project walk).
- `scan` should report swap usage and its biggest holders (`top -o mem -stats pid,command,mem,cmprs`, `sysctl vm.swapusage`), with the advice to restart Docker Desktop or lower its memory limit.

### REQ-027 · Issue #47 · Hard-linked cache files are counted as reclaimable even when links outside the cleanup set retain their blocks

- Status: delivered
- Delivered by: PR #50 (merged 2026-10-31)

- Do not simply exclude every inode with `nlink > 1`: multiple links wholly inside the selected set can be reclaimed.
- Ensure audit `freedBytes` uses suitable accounting or is explicitly marked estimated. Per-path before/after `du` is insufficient.
- Please keep this remaining part of #47 tracked: measure links in the actual upperdir deletion set, or use an explicitly estimated link-aware result on this branch too.
- Add a regression that checks the audit's `freedBytes` when a hard link outside the deleted upperdir path survives.

### REQ-028 · Issue #48 · Recursive container project discovery ignores configured roots; effective per-environment roots are absent from reports

- Status: delivered
- Delivered by: PR #50 (merged 2026-10-31)

- Passing an arbitrary custom path to a recursive host scan does not ensure discovery of a project at that path inside a container.
- Ensure requested container roots reach both traversal policy and project discovery, including deeper DinD levels.
- Expose effective roots per environment, search-depth limits and known exclusions/skips. Make clear that `scanStatus: complete` means complete within that scope.
- Report selected roots that are absent, inaccessible, pruned or never searched.
- Add a full scan-level fixture with a lockfile-backed project outside all default container roots. Test custom root selection at two Docker levels while preserving mount/exclusion safeguards.
- Related: #23/#24 cover mount boundaries and exclusions, which should remain enforced.

### REQ-029 · Issue #49 · Address all 2 open issues in link-foundation/disk-space-saviour

- Status: delivered
- Delivered by: PR #50 (merged 2026-10-31)

- Native sub-issues and the complete closing-reference block below jointly define the required scope.
- Open issues found in the repository: 2
- Issues requested in this single pull request: 2
- Issues selected for native sub-issue attachment: 2
- GitHub sub-issue limit per parent issue: 100
- #47 Hard-linked cache files are counted as reclaimable even when links outside the cleanup set retain their blocks — opened 2026-10-31
- #48 Recursive container project discovery ignores configured roots; effective per-environment roots are absent from reports — opened 2026-10-31
- Read every issue listed above (including its comments) and fully implement what it asks for.
- Do all of the work in this single pull request. Do not defer any listed issue to a follow-up pull request.
- The pull request description **must** close this issue and **every** issue listed above, so that merging the pull request closes all of them at once.
- GitHub requires the full closing syntax for each issue: one keyword per issue. `Fixes #1, #2` only closes `#1`. Use the block below verbatim (plus `Fixes #<this issue>` for this issue).
- If an issue turns out to be already resolved or not reproducible, say so explicitly in the pull request description — but still keep its closing reference so it is closed on merge.

### REQ-030 · Issue #51 · 0.23.0 follow-up: upperdir cleanup audit still counts externally hard-linked blocks as freed

- Status: delivered
- Delivered by: PR #52 (merged 2026-11-01)

- Create an 8 MiB file under a fixture `cache` directory and another hard link outside `cache`.
- Measure `allocatedBytes(['/cache'], path.posix)`, delete only the fixture cache directory, and measure again.
- Make upperdir cleanup accounting aware of device/inode identities and links outside the actual deletion set, or report an explicitly estimated, link-aware result rather than labeling the per-path `du` delta as actual freed space.
- Preserve the distinction between allocated/reachable, shared, estimated reclaimable and physically freed bytes in entries and totals.
- Add an audit-level regression using the authoritative upperdir path and an external surviving hard link; assert the retained file blocks are not credited as physically freed.
- Cover internal multiple links, links split across selected paths/batches, and ordinary single-link files without double counting.
- Keep all mount, exclusion, liveness and non-regenerable-data protections. This accounting fix must not broaden deletion scope.
- Do not remove the surviving hard links merely to match the reported number.
- Use controlled before/after filesystem evidence when verifying actual reclamation.

### REQ-031 · Issue #55 · sanitized-upload-staging misses /tmp/hive-mind-log-upload-\* staging dirs

- Status: delivered
- Delivered by: PR #58 (merged 2026-11-14)

- Extend the `sanitized-upload-staging` rule to recognize `{TMP}/hive-mind-log-upload-*` staging directories (which hold a `sanitized.log`), so the ~512 MiB of hive-mind / `gh-upload-log` sanitized-upload staging dirs under `/tmp` are found and cleaned; the current patterns (`{TMP}/log-tmp-hive-mind-log-upload-*-sanitized-*`, `{TMP}/log-home-box-hive-telegram-bot-*`) do not match them.
- Keep the existing stale-age and liveness checks for the new pattern.
- Match the existing rule's tier: moderate-tier, not safe-tier (the existing `sanitized-upload-staging` rule is moderate-tier).
- If this layout is intentionally unsupported, document that, because these dirs accumulate hundreds of MiB per task.

### REQ-032 · Issue #56 · Add GitHub CLI run-log cache (~/.cache/gh/run-log-\*.zip) as a cleanup candidate

- Status: delivered
- Delivered by: PR #58 (merged 2026-11-14)

- Add a cleanup/cache rule for the GitHub CLI run-log cache `~/.cache/gh/run-log-*.zip` (downloaded CI run logs, re-created by `gh run view --log` and similar; cache data, not source or auth state).
- Place it in the safe tier, because these files are re-downloadable.
- Mark it busy (`busy: ['gh']`, or an equivalent liveness check) while `gh` is running.
- Apply the normal stale activity window so an in-progress log download is protected.
- Aggregate as one candidate per user/home.
- If this cache is deliberately excluded, document the reason.

### REQ-033 · Issue #57 · Address all 2 open issues in link-foundation/disk-space-saviour

- Status: delivered
- Delivered by: PR #58 (merged 2026-11-14)

- Native sub-issues and the complete closing-reference block below jointly define the required scope.
- Open issues found in the repository: 2
- Issues requested in this single pull request: 2
- Issues selected for native sub-issue attachment: 2
- GitHub sub-issue limit per parent issue: 100
- #55 sanitized-upload-staging misses /tmp/hive-mind-log-upload-\* staging dirs — opened 2026-11-14
- #56 Add GitHub CLI run-log cache (~/.cache/gh/run-log-\*.zip) as a cleanup candidate — opened 2026-11-14
- Read every issue listed above (including its comments) and fully implement what it asks for.
- Do all of the work in this single pull request. Do not defer any listed issue to a follow-up pull request.
- The pull request description **must** close this issue and **every** issue listed above, so that merging the pull request closes all of them at once.
- GitHub requires the full closing syntax for each issue: one keyword per issue. `Fixes #1, #2` only closes `#1`. Use the block below verbatim (plus `Fixes #<this issue>` for this issue).
- If an issue turns out to be already resolved or not reproducible, say so explicitly in the pull request description — but still keep its closing reference so it is closed on merge.

### REQ-034 · Issue #59 · Make Bun the default runtime and package manager; keep Node.js only as fallback

- Status: delivered
- Delivered by: PR #63 (merged 2026-12-04)

- Make **Bun the default runtime and package manager** for this project.
- Node.js should remain supported only as a fallback/compatibility runtime.
- Update documentation, CI/CD, scripts, examples, and package metadata so a new contributor or CI job reaches for Bun first.
- Many scripts are `.mjs` and assume Node APIs; these should keep working under Bun, and CI should prove it.
- Define which commands are Bun-first, and when Node.js/npm is still required (e.g., npm publishing or a documented compatibility path).
- Decide the policy for `package-lock.json`: keep it for Node fallback with an explicit generated-from-bun note, or document why both exist. Ensure the chosen policy is enforced or checked.
- Update `scripts/check-package-manager.mjs` (or replace it) so the release flow expects Bun by default and accepts npm only as the documented fallback.
- `test` → `bun test --timeout 30000`
- `check` and other chained scripts → `bun run ...`
- Keep a clearly named Node fallback (e.g. `test:node`, `check:node`) instead of making npm the default.
- Update `examples/universal-app/package.json` internal `npm run build` calls to `bun run build`.
- Update `docs/CONTRIBUTING.md` to use Bun in the primary workflow.
- Update `examples/universal-app/README.md` and any other docs that show npm commands.
- Keep Node.js commands documented as fallback, clearly labeled.
- Make Bun the default install/runtime for lint, format, duplication, unit tests, example builds, smoke tests, and release tooling where possible.
- Add/pin `oven-sh/setup-bun` with a single default `bun-version`.
- Keep the Node.js leg in the test matrix as the fallback compatibility check.
- Ensure release/publish jobs still work and document any step that must stay on npm (e.g., `npm publish`).
- Update `actions/setup-node` usage to only the jobs that genuinely need Node.js.
- Make every runnable example Bun-first.
- `README.md` and `docs/CONTRIBUTING.md` present Bun as the default in every install/test/build command, with Node.js clearly marked as fallback.
- `package.json` declares Bun as the package manager and primary test/check scripts run through Bun.
- A Bun lockfile is committed as the primary lockfile, and the `package-lock.json` policy is documented and intentional.
- `scripts/check-package-manager.mjs` (or its replacement) accepts and enforces the Bun-first policy; release CI passes with it.
- Default CI jobs use Bun; the Node.js matrix leg remains as a compatibility check.
- `examples/universal-app` scripts and README are Bun-first.
- No doc, script, or workflow says Bun is primary while the executable default is npm/Node.
- All checks pass on both Bun (default) and Node.js (fallback).
- Deno support should not regress; it remains a separate runtime leg.

### REQ-035 · Issue #60 · APFS clone shared blocks are counted as reclaimable: safe clean reported 70.2 GiB freed but actual free space rose ~15 GiB

- Status: delivered
- Delivered by: PR #63 (merged 2026-12-04)

- `report.totals.safe` in `src/scan.js` / `src/report.js`
- Detect APFS clones properly on macOS. The platform exposes:
- Teach the accounting layer about clone reference counts, not only hard links, so `bytes` means physically reclaimable bytes.
- Mark `freedEstimated` in the aggregate `Freed ...` line, and do not add clone-apparent bytes to the safe total.
- Add a regression test using `cp -c` (or a prepared fixture): a cloned file/directory must report ~0 reclaimable bytes and must be classified as shared, not safe.
- A `cp -c` clone of an installed app is not counted as safe reclaimable space.
- The `SHARED WITH INSTALLED APPS` section and safe totals agree with `df`/`statfs` deltas within a reasonable tolerance.
- `dss clean` with only clone items does not report tens of GiB freed when the host free-space delta is ~0.
- The regression test fails on the current `installedCopy` heuristic and passes with the fix.
- Docs no longer claim that all APFS clones sharing every block are always detected by the executable-inode check.
- are never offered") should be corrected or qualified once detection is fixed.

### REQ-036 · Issue #61 · clean prints estimated freed bytes as actual 'Freed X GiB' and does not report the host free-space delta

- Status: delivered
- Delivered by: PR #63 (merged 2026-12-04)

- `src/report.js:526` (`entryLine`) chooses `freedBytes` for removed entries and never appends an `(estimated)` marker, unlike scan item lines which do use `item.sizeEstimated`.
- Print `Freed X GiB (estimated)` when any removed entry has `freedEstimated`, and `Freed X GiB` only when every entry was measured.
- Add an `(estimated)` marker to per-entry and per-environment `freed` values, matching the existing scan item behaviour.
- Add a test that a clean with only estimated entries prints `(estimated)` and a test that a measured clean does not.
- `dss clean` never prints an unqualified `Freed X GiB` when any removal is an estimate.
- The summary includes a real free-space delta when `statfs` is available.
- A dry run and a real clean distinguish "would free (estimated)" from a measured result.
- Tests cover estimated vs measured output.
- The fix should cover both `remove` and `command` audit entries.

### REQ-037 · Issue #62 · Address all 3 open issues in link-foundation/disk-space-saviour

- Status: delivered
- Delivered by: PR #63 (merged 2026-12-04)

- Native sub-issues and the complete closing-reference block below jointly define the required scope.
- Open issues found in the repository: 3
- Issues requested in this single pull request: 3
- Issues selected for native sub-issue attachment: 3
- GitHub sub-issue limit per parent issue: 100
- #59 Make Bun the default runtime and package manager; keep Node.js only as fallback — opened 2026-12-03
- #60 APFS clone shared blocks are counted as reclaimable: safe clean reported 70.2 GiB freed but actual free space rose ~15 GiB — opened 2026-12-04
- #61 clean prints estimated freed bytes as actual 'Freed X GiB' and does not report the host free-space delta — opened 2026-12-04
- Read every issue listed above (including its comments) and fully implement what it asks for.
- Do all of the work in this single pull request. Do not defer any listed issue to a follow-up pull request.
- The pull request description **must** close this issue and **every** issue listed above, so that merging the pull request closes all of them at once.
- GitHub requires the full closing syntax for each issue: one keyword per issue. `Fixes #1, #2` only closes `#1`. Use the block below verbatim (plus `Fixes #<this issue>` for this issue).
- If an issue turns out to be already resolved or not reproducible, say so explicitly in the pull request description — but still keep its closing reference so it is closed on merge.

### REQ-038 · Issue #64 · We need to double check our dss correctly detects all cases common for developers

- Status: delivered
- Delivered by: PR #69 (merged 2026-12-11)

- All `node_modules` unless have manual changes (we should be able to detect these and show them, so use can decide so safe them, or discard) or locked any file in any running process are safe to delete.
- Such similar folders should be supported for top 30 programming languages and package managers, we must double check that.
- So everything recomputable or recoverable from internet should be safe for deletion, but we must confirm that it actually recoverable.
- Everything must be configurable so user can ask to do everything anyway, or do scan with skipping any detection.
- #65 is a hard blocker for validating real cleanup on this host: `dss clean --dry-run` currently plans `0 B`.
- #66 and #67 can be implemented independently, but their deletion path cannot be verified end-to-end until #65 is fixed.

### REQ-039 · Issue #65 · Non-root Linux: unreadable root processes block every item, so dry run plans 0 B

- Status: delivered
- Delivered by: PR #69 (merged 2026-12-11)

- An unreadable root process should only block paths it plausibly uses, for example:
- paths named by its readable `cwd`, `exe`, `argv` or open fds;
- paths owned by the process uid/gid (for non-root processes);
- daemon storage for `dockerd`/`containerd`;
- not every path merely because root could access it.
- At minimum, provide an explicit opt-in (for example `--ignore-unreadable`, or a library option) and treat the blocker as a named condition with measured bytes so the dry run shows what would free it.

### REQ-040 · Issue #66 · Scan misses obsolete VS Code extension versions listed in .obsolete (408 MiB here)

- Status: delivered
- Delivered by: PR #69 (merged 2026-12-11)

- Add a safe-tier rule `vscode-obsolete-extensions` that removes obsolete (superseded) VS Code extension versions, which `dss` 0.26.0 does not report at all (~408 MiB marked-but-existing on the reporting host).
- Read `~/.vscode/extensions/.obsolete` and `~/.vscode-server/extensions/.obsolete` (and the same marker file under Cursor/Windsurf/Qoder server homes if they use it).
- Delete only directories whose `.obsolete` entry is `true` and whose directory actually exists.
- Re-read the marker and check open files right before deletion.
- Preserve the safety rationale: VS Code wrote the marker and no longer loads those versions; old versions are re-downloadable from the marketplace; the active version is not listed in `.obsolete`, so only stale versions are removed and no busy blocker is needed for a running VS Code.

### REQ-041 · Issue #67 · Scan misses common developer caches: HuggingFace, thumbnails, vscode-cpptools, TabNine, Helm, Firefox snap profile

- Status: delivered
- Delivered by: PR #69 (merged 2026-12-11)

- Add a `vscode-cpptools-cache` rule for `~/.cache/vscode-cpptools` (or its `ipch`/browse subdirectories), safe tier, busy when the cpptools process runs.
- Add a `tabnine-models` rule for `~/.local/share/TabNine/models` only, safe tier, busy when TabNine runs; leave `team_learning` and other user data alone.
- Add a `helm-repo-cache` rule for `~/.cache/helm`, safe tier, busy while `helm` runs.
- Add a `thumbnails-cache` rule for `~/.cache/thumbnails`, safe tier, no busy check needed (thumbnails regenerate on demand).
- Add a `huggingface-cache` rule for `~/.cache/huggingface/hub` and `~/.cache/huggingface/xet`, moderate tier with liveness checks; only the download cache, never user-created model directories outside it.
- Extend `firefox-http-caches` to also match the Snap profile path `~/snap/firefox/common/.cache/mozilla/firefox/*/cache2` (and the equivalent `startupCache` path if appropriate); the current rule only matches `~/.cache/mozilla/firefox/*/cache2`.
- (Worth considering) Treat `~/.local/share/JetBrains/Toolbox/apps` (~8.9 GiB of re-downloadable IDE installations) as moderate tier with explicit consent, not safe tier, since these are installations rather than caches.

### REQ-042 · Issue #68 · Linux scan says swap is '(managed by macOS)'

- Status: delivered
- Delivered by: PR #69 (merged 2026-12-11)

- Fix `src/report.js` (~line 450), which hardcodes the swap suffix `(managed by macOS)` and prints it on Linux hosts where swap is kernel-managed.
- Use a platform-neutral label (`Swap: 0 B used of 2.0 GiB (kernel-managed)`) or choose the text by platform; `src/swap.js` already carries the platform-neutral wording `Swap is managed by the kernel` for the Linux advice path.
- Acceptance: on any Linux host, `dss scan`'s third line must not contain `(managed by macOS)` (the adjacent `VmSwap in /proc/<pid>/status` block is already Linux-specific, so the macOS text is contradictory).

### REQ-043 · Issue #71 · Umbrella: 0.27.0 local test findings and requested capabilities

- Status: delivered
- Delivered by: PRs #83, #86–#93 (umbrella #71's sub-issues #72–#81 landed across these PRs; each sub-issue has its own REQ block below)

- Self-detect disk usage it cannot recognise and offer opt-in automatic issue reporting. → sub-issue #74
- Use all **real** CPU cores (4 here) for scan/measure background workers. → sub-issue #75
- #72 — Report VS Code extension leftovers when VS Code is absent (1.9 GiB)
- #73 — Consent-based cleanup of installed software (Steam, JetBrains, Python, rustup/Snap)
- #74 — Detect unrecognised usage and opt-in automatic issue reporting
- #76 — Links Notation as the default report/config/CLI representation
- #77 — Built-in browser viewer (`dss view`) with auto-load and demo mode
- #78 — Fix clean false-positive `systemd` blocker and `--from/--report` re-scan timeouts
- #79 — Repair package registries (apt sources) before consent-based uninstall
- #80/#81 overlap #73 and should be implemented together with it.

### REQ-044 · Issue #72 · [bug] VS Code extension leftovers are not reported when VS Code is uninstalled (1.9 GiB)

- Status: delivered
- Delivered by: PR #83 (merged 2026-12-11)

- Detect that no local VS Code-family editor is installed (no `code`/`codium`/`cursor` CLI or app dir).
- When absent, report the whole `~/.vscode/extensions` directory as a **leftover in the `moderate` tier**, with `requiresConfirmation` so nothing is deleted without explicit consent.
- Do **not** report it as a leftover when any VS Code-family editor or a remote server still uses it (`code`, `codium`, `cursor`, `~/.vscode-server` in active use).
- When an editor is installed, keep the current `.obsolete`-only behaviour.
- Keep the existing `.obsolete` recheck before deletion.
- A rule (e.g. `vscode-extensions-leftover`) reports current extension dirs in `moderate` when no editor marker is present.
- `requiresConfirmation` is set; `--yes` alone is not enough.
- No deletion when `code`/`codium`/`cursor` or an active `~/.vscode-server` is detected.
- Unit tests cover: editor absent → reported; editor present → not reported; `.obsolete` behaviour unchanged.
- Docs list the new rule and its tier/consent flag.

### REQ-045 · Issue #73 · [enhancement] Consent-based cleanup of installed software (Steam, JetBrains, Python, rustup/Snap)

- Status: delivered
- Delivered by: PR #90 (merged 2026-12-11)

- It is **not** a cache, so it must not be in `safe`, but it should be discoverable and cleanable with explicit consent.
- **Detect** installed software and its size, cross-platform where practical, and mark it `kind: 'package'`/`leftover` in `moderate` or `aggressive`.
- **Never auto-delete.** Every item needs explicit confirmation (`requiresConfirmation` + a dedicated `--remove-…`/`--uninstall-…` flag, or interactive yes).
- **Prefer official uninstall** and record the exact command in the item:
- Python: `python3 -m pip uninstall <package>`; never delete all of `site-packages` blindly.
- verify ownership markers (expected manifest/metadata, not just a name);
- verify no running process uses the path (reuse liveness checks);
- never touch user data by default (Steam games/saves, JetBrains projects/settings, Python user code, toolchain projects);
- **Separate user data from install data** so "uninstall the app" never means "delete my games/projects".
- Rules exist for JetBrains Toolbox apps, Steam, global Python packages, rustup (native + Snap), and similar package managers where feasible.
- Items are moderate/aggressive and always `requiresConfirmation`.
- Official uninstall is attempted/offered first; failures fall back to a guarded manual removal of the managed directory only.
- Running-process and ownership-marker checks are enforced before manual removal.
- Tests cover detection, consent gating, official-command selection, and refusal when a process is running.
- Docs describe the consent flags and the user-data boundary.
- Deleting user data or a working installation must be impossible without explicit confirmation, so it should land only with a thorough test matrix.
- On this host `/etc/apt/sources.list.d` is empty and the third-party lists live in `~/apt-sources-backup`, so registry repair should run (with consent and backups) before the official uninstall path.

### REQ-046 · Issue #74 · [enhancement] Detect unrecognised disk usage and offer opt-in automatic issue reporting

- Status: delivered
- Delivered by: PR #89 (merged 2026-12-11)

- `dss` cannot tell the user what it _cannot_ classify.
- On the local host, `dss usage` found large uncovered directories (JetBrains 8.8 GiB, Python 6.9 GiB, Steam 4.0 GiB, Snap rustup 2.2 GiB) that `dss scan` never mentioned, and there was no built-in way to surface that gap or report it upstream.
- Add a way to diff the volume tree (`usage`) against rule coverage:
- list uncovered directories/files above a threshold (default e.g. 100 MiB);
- dry-run/preview by default; never create an issue without an explicit flag;
- The report should include the top gaps, sizes, markers that identified them, and the dss version/platform.
- A command lists uncovered usage above a configurable threshold.
- Output is Links Notation by default and JSON on request.
- `--create-issue` is opt-in, previews first, redacts paths, and dedupes.
- Tests cover gap detection, thresholding, redaction, and dry-run issue payloads.
- Docs explain how to use it to report a missing rule.

### REQ-047 · Issue #75 · [enhancement] Size background workers to all real CPU cores

- Status: delivered
- Delivered by: PR #84 (merged 2026-12-11)

- Add `--jobs N` / `--workers N` to override, and `--jobs 1` to force serial.
- Keep output deterministic and bounded (no unbounded Promise fan-out; never exceed the limit).
- Report the effective worker count in verbose/timing output.
- A `realCoreCount()` helper with platform coverage and a safe fallback.
- Default limit = real cores; `--jobs` overrides.
- No phase creates more concurrent workers than the limit.
- Tests cover the helper, override, and serial mode.
- Docs mention CPU usage and `--jobs`.
- Keep Docker snapshot phases at concurrency 1.

### REQ-048 · Issue #76 · [enhancement] Links Notation as the default report, config, and CLI representation

- Status: delivered
- Delivered by: PRs #86, #87, #88 (Links Notation serializer, default output, and config files; merged 2026-12-11/12)

- The project should adopt the [Associative Tech Stack](https://github.com/link-assistant/formal-ai/blob/main/docs/associative-tech-stack.md) so knowledge is inspectable as a links network with **Links Notation** as the portable text form.
- Make Links Notation the default human-readable representation for:
- Keep JSON as an explicit machine format (`--json`/`--format json`) for compatibility and tests.
- Provide a serializer (and parser where needed) with round-trip tests. A minimal indented-links writer is acceptable first; adopting `links-notation`/`lino-objects-codec` is preferred where it does not add heavy runtime coupling.
- Document the grammar with a small example report, e.g.:
- Avoid breaking existing consumers: `--json` output stays stable; the new default can be gated by a major/minor release note and a changeset.
- Default report output is valid, nested, indented Links Notation.
- Config and CLI options can be expressed/read via Links Notation.
- `--json` remains available and unchanged for existing schemas.
- Serializer/parser round-trip tests, including escaping and deep nesting.
- Docs: grammar, examples, and how to switch formats.
- Changeset documents the default-format change.

### REQ-049 · Issue #77 · [enhancement] Built-in browser viewer (dss view) with auto-loaded report and demo mode

- Status: delivered
- Delivered by: PR #93 (merged 2026-12-12)

- Users must copy JSON/Links Notation or upload a file.
- Add `dss view [report]`:
- reuse an open viewer/server where possible; free a fixed local port or choose one.
- Never send report contents to a third party. A Pages link may carry only data the user explicitly chooses to share.
- Make it work from the published npm package without requiring a Vite build at runtime (bundle the viewer assets or generate a self-contained page).
- `dss view` with no argument opens demo mode.
- `dss view report.json` opens that report without manual copy/upload.
- `--no-open` prints the URL and exits/serves as documented.
- Offline path works without network access.
- Tests cover argument handling, demo mode, and report loading.
- Docs show the command and the Pages/offline options.

### REQ-050 · Issue #78 · [bug] 0.27.0 local run: clean false-positive systemd blocker and --from/--report re-scan timeouts

- Status: delivered
- Delivered by: PR #83 (merged 2026-12-11)

- Either way the re-check must agree with `scan`.
- Using a saved report should be cheap and deterministic.
- Make `clean`'s safety re-check use the same stat/ownership facts as `scan`; a uid-0 process that neither owns the path nor names it in argv must not block a user-owned path (keep the `--ignore-unreadable` escape hatch).
- Ensure `--from`/`--report` use the supplied report without a fresh full scan; require an explicit `--fresh` to rescan.
- Keep the existing safety checks (recent writes, running tools, open files) intact.
- Regression test: a user-owned cache with an unreadable root `systemd` is cleanable after a clean scan.
- Regression test: `clean --from <report>` does not run `scan`(all roots) unless `--fresh` is passed.
- The false-positive item from the local run is freed by a normal safe clean.
- No weakening of recent-write/open-file/running-tool checks.

### REQ-051 · Issue #79 · [enhancement] Automatically repair package registries (apt sources) before consent-based uninstall

- Status: delivered
- Delivered by: PR #92 (merged 2026-12-12)

- Before an uninstall/cleanup that needs a package manager, `dss` should detect and offer to **repair** the registry:
- **Detect broken state** without changing anything:
- **Restore third-party sources** only from verified vendor definitions (official URLs/keys) or an explicit backup, never from arbitrary content. Validate key fingerprints and signatures.
- **Verify** the repair with `apt-get update` and a resolution check, then continue the original uninstall.
- **Fall back safely** if repair is impossible: use the package manager's offline/dpkg path, the vendor's own uninstaller, or the guarded manual removal from #73 — never force a broken repo.
- Read-only diagnosis lists missing/disabled/broken sources and the packages that depend on them.
- `--repair-registries` (or similar) previews and applies a repair with backups, root checks, and an audit entry.
- Official Ubuntu sources are regenerated for the detected release/arch; third-party lists are restored only from verified definitions/backups.
- `apt-get update` succeeds after repair, and the original uninstall proceeds.
- Tests cover detection, dry-run diff, backup creation, and the no-root refusal path.
- Docs explain the safety model and how to disable the behaviour.
- #74 — repair plans/diffs should also be representable in Links Notation.

### REQ-052 · Issue #80 · feat: support multi-method uninstallation, fallback recovery, and deep cleanup for JetBrains IDEs, Steam, and similar apps

- Status: delivered
- Delivered by: PRs #90 and #92 (consent-based installed-software cleanup in #90; apt repo/keyring cleanup and registry repair in #92; merged 2026-12-12)

- Ensure `disk-space-saviour` can detect, cleanly uninstall, recover from broken uninstallers, and wipe leftover data/repositories for multi-method Linux software—specifically **JetBrains IDEs (via Toolbox, Snap, or standalone `.tar.gz`)** and **Steam (via `apt`/`.deb`, Snap, or Flatpak)**, as well as similar applications that scatter caches, desktop entries, and package repositories across the system.
- Check Snap (`snap list`).
- Check JetBrains Toolbox installs (`~/.local/share/JetBrains/Toolbox/apps/`).
- Check standalone archives and `.desktop` launcher `Exec=` paths (`~/.local/share/applications/jetbrains-*.desktop`, `/usr/share/applications/`).
- **Official uninstall + Fallback recovery:**
- Attempt official uninstall first (e.g., `snap remove` or Toolbox CLI/GUI).
- **Fallback for broken/outdated Toolbox:** Outdated Toolbox versions (e.g., 2022 builds) frequently fail with _"failed to remove"_ due to corrupted internal state or locked processes. When official removal fails or stalls:
- Terminate lingering processes (`pkill -f -i jetbrains`).
- Remove Toolbox and IDE directories (`~/.local/share/JetBrains/Toolbox`).
- Remove desktop shortcuts and autostart entries (`~/.local/share/applications/jetbrains-*.desktop`, `~/.config/autostart/jetbrains-*.desktop`).
- Clean up generated CLI wrapper scripts in `~/.local/bin/` or `/usr/local/bin/`.
- **Deep cleanup (with safety prompt / dry-run):**
- Offer removal of leftover caches, configs, and Java prefs (`~/.config/JetBrains/`, `~/.cache/JetBrains/`, `~/.local/share/JetBrains/`, `~/.java/.userPrefs/jetbrains`) while warning that user settings/local history will be wiped (and confirming source code directories are untouched).
- **Multi-method detection & Official uninstall:**
- Detect `steam-launcher` / `steam` via `dpkg`/`apt`, Snap, or Flatpak.
- Run `apt purge steam-launcher steam` and `apt autoremove --purge`.
- **Fallback & Residual Cleanup:**
- **Non-empty system directories:** `dpkg` often leaves behind `/usr/lib/steam/steam_launcher` (due to `__pycache__` or runtime files) with a warning (`directory '/usr/lib/steam/steam_launcher' not empty so not removed`). Safely remove residual `/usr/lib/steam`.
- **Repository & GPG key cleanup:** Remove third-party repo definitions and signing keys added during manual `.deb` installs (`/etc/apt/sources.list.d/steam*.list`, `/usr/share/keyrings/steam.gpg`) and run `apt update`.
- **User data & game libraries:** Removing `steam-launcher` only frees ~4 MB (the bootstrapper). Offer cleanup of the actual multi-gigabyte Steam client, Proton prefixes, and game files (`~/.steam`, `~/.local/share/Steam`, `~/.steampath`, `~/.steampid`), plus detection of secondary Steam library folders.

---

- **Layered Detection:** Scan `apt`/`dpkg`, `snap`, `flatpak`, user-space managers (like Toolbox), and `.desktop` `Exec=` targets before recommending a removal path.
- **Graceful Fallback Pipeline:** `Official Uninstaller` -> `Process Termination` -> `Forced Directory & Launcher Cleanup` -> `Orphaned Dependency & Repo Cleanup`.
- **Safe Deep-Clean Tiering:** Separate **App Binaries** (safe/default) from **User Configs & Data** (opt-in with disk space impact preview) and **Third-Party Apt Repos/Keys**.
- **Dry-Run & Recovery Logging:** Log every removed path/package and support `--dry-run` so users can verify what will be deleted before execution.
- Overlaps heavily with #73 (consent-based cleanup of installed software) — the multi-method detection, fallback pipeline and deep-cleanup tiering requested here should be implemented as part of #73's design so the two stay consistent.
- **JetBrains Toolbox** — `jetbrains-toolbox-apps` detects product directories under `~/.local/share/JetBrains/Toolbox/apps` (manifest-verified via `product-info.json`; stray directories are never reported). Removal is consent-gated behind `--remove-jetbrains-toolbox-apps`, and the item reason directs users to uninstall the product in Toolbox first (official-first), with manual removal as the guarded fallback. Running IDE processes block removal. (#73, PR #85)

### REQ-053 · Issue #81 · feat: interactive, user-reviewed uninstallation & fallback cleanup for JetBrains, Steam, Rust (rustup), and VS Code

- Status: delivered
- Delivered by: PRs #90 and #92 (consent-based installed-software cleanup in #90; apt repo/keyring cleanup and registry repair in #92; merged 2026-12-12)

- Before executing any removal, cleanup, or fallback step:
- **No silent destructive actions:** Every proposed action (official uninstall, fallback directory wipe, config/extension deletion, or apt repo removal) must be explicitly reviewed and confirmed by the user.
- **Per-action consequence breakdown:** For each step, clearly display:
- **What will be removed:** Exact package names, commands, or file paths, plus total disk space reclaimed.
- **What is preserved:** Confirmation that user source code/project repositories are untouched.
- **What will be lost / side effects:** E.g., loss of IDE settings/keymaps/local history, installed VS Code extensions, downloaded Steam games/Proton prefixes, or active Rust toolchains/compilers (`cargo`, `rustc`), and whether a reboot/re-login or `apt update` is triggered.
- **Tiered Consent Separation:** Strictly separate **Safe Caches**, **Application Binaries**, and **User Configs/Extensions/Data** (Moderate/Explicit Consent Tier) so users never accidentally wipe active environments.

---

- Check Snap (`snap list` for `rustup`), native binaries (`which rustup cargo rustc`), `~/snap/rustup/`, `~/.rustup/`, `~/.cargo/`, and shell `PATH` hooks (`~/.bashrc`, `~/.profile`, `~/.zshrc`).
- **Consequence Disclosure:** Warn that `cargo` and `rustc` compilers will no longer be available and cached crate registries will need to be re-downloaded if Rust is reinstalled.
- Check `dpkg -l` (exact match for `code` / `code-insiders`, avoiding false positives like `amd64-microcode` or `dmidecode`), `snap list`, `flatpak list`, and orphaned directories (`~/.vscode`, `~/.config/Code`, `~/.cache/Code`, `~/snap/code`).
- Remove `~/.local/share/JetBrains/Toolbox`.
- Check `dpkg -l` (`steam-launcher`, `steam`), `snap list`, `flatpak list`, and user data (`~/.steam`, `~/.local/share/Steam`).
- All four ecosystems (Rust/rustup, VS Code, JetBrains, Steam) are detected across Snap, `apt`/`dpkg`, Flatpak, and user-space directories (including orphaned leftovers where the main binary is already gone).
- Every destructive step executes through a fallback-capable pipeline (`Official Uninstaller` -> `Process Termination` -> `Residual File & Launcher Removal` -> `Repo/Key Cleanup`).
- Interactive review mode presents a clear summary of **exact paths/packages**, **reclaimed size**, and **consequences/data loss risks** before prompting for user confirmation on each action.
- `--dry-run` outputs the full plan, fallback triggers, and consequence descriptions without modifying the filesystem.
- **Tiered consent separation:** safe / moderate / aggressive tiers, and every destructive rule requires an explicit flag (`--remove-vscode-extensions`, `--remove-vscode-user-data`, `--remove-jetbrains-toolbox-apps`, `--remove-steam-data`, `--remove-python-packages`). Consent flags can never be enabled through configuration files or environment variables. (#73, #76)
- **Consequence disclosure per item:** each reason states what is removed and what is preserved — e.g. Steam: "deletes every downloaded game, Proton prefix and save that is not synced to the Steam Cloud; uninstall individual games through Steam first to keep their saves"; JetBrains: "uninstall the product in Toolbox first — manual removal deletes only this build directory, never projects or settings". (#73)

### REQ-054 · Issue #82 · Support scanning, disk space accounting, and safe uninstallation of self-contained package managers and toolchains (Homebrew, Pixi, etc.)

- Status: delivered
- Delivered by: PR #91 (merged 2026-12-12)

- Measure the **full disk footprint** (install prefix + caches + global environments) of self-contained package managers like **Pixi** and **Homebrew / Linuxbrew**.
- During a real cleanup session on Linux (`x86_64`), removing **Pixi** and **Homebrew (Linuxbrew)** revealed several practical edge cases that `dss` should account for:
- Pixi/Rattler environments share files via hardlinks/reflinks. `dss` already has hardlink-aware measurement (`sharedBytes` vs. `allocatedBytes`), which should be applied when calculating reclaimable space for Pixi global tools vs. full Pixi removal.
- System-wide prefixes like `/home/linuxbrew/.linuxbrew` may require `sudo` (or fail cleanly if unprivileged/absent), so `dss` should check ownership/permissions upfront before attempting deletion.
- Even after shell configs are cleaned and `exec $SHELL` is run, existing terminal sessions retain the old `PATH` inherited from the parent terminal/desktop session—`dss` should emit a clear post-cleanup hint to open a new shell or reset `PATH`.
- Detect installed self-contained package managers and standalone toolchains (`pixi`, `homebrew`/`linuxbrew`, and similar managers).
- Require explicit user opt-in (e.g., `--remove-toolchain pixi` / `--remove-toolchain homebrew` or an interactive confirmation) and never delete an active package manager automatically in `safe` tier.
- Verify no running processes execute from or hold open files inside the prefix (`/proc/*/exe`, `/proc/*/fd`, `cwd`, `lsof`).
- Check write/ownership permissions upfront (e.g., report clearly when `/home/linuxbrew/.linuxbrew` requires `sudo` rather than failing mid-way).
- Detect matching `PATH` / `shellenv` lines in `~/.bashrc`, `~/.profile`, `~/.bash_profile`, `~/.zshrc`, `~/.config/fish/config.fish` (and XDG equivalents).
- Print a post-removal note reminding the user to start a new terminal session so inherited `PATH` entries are cleared.
- `dss scan` and `dss usage` accurately report total and hardlink-deduplicated disk usage for **Pixi** (`~/.pixi` + `~/.cache/rattler`) and **Homebrew / Linuxbrew** (`$HOMEBREW_PREFIX` + `$HOMEBREW_CACHE`), separating safe caches from installed toolchains.
- Liveness checks block removal if any running process is using binaries or environments managed by Pixi or Homebrew.
- Explicit uninstall workflow safely removes the manager directories, checks permissions upfront (handling `root`-owned `/home/linuxbrew/.linuxbrew` gracefully), and optionally cleans `PATH` / `shellenv` entries from shell rc files with backup + dry-run preview.
- Audit log records all removed directories, modified shell config backups, and measured/estimated freed bytes.
