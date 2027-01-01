# Changelog

## 0.45.0

### Minor Changes

- 6e831b3: Inventory temporary checkouts, extracted Node runtimes and cached tool sources. Protect Docker Desktop patches and unverified Python bytecode. Report JSON preview progress on stderr and share short-lived preview probes.

## 0.44.0

### Minor Changes

- 60ac00b: Add explicit one-time cleanup plans with per-path approval and verification. Identify formal-ai storage activity by path and explain partial Docker measurements and skipped cleanup selections.

## 0.43.0

### Minor Changes

- 5ceb0fd: Enforce the default activity window, discover temporary projects and macOS storage, and measure nested Docker caches.

## 0.42.0

### Minor Changes

- e01cc9b: Distinguish partial scan coverage from safe cleanup, protect application history and unverified downloads, enforce explicit age limits, and align npm support with the Node 22 dependency floor.

## 0.41.1

### Patch Changes

- Recover hosted runner allocation failures and verify preview, package, security and deployment results in CI.

  Allow releases after generated preview updates and validate GitHub dependency comparisons.

## 0.41.0

### Minor Changes

- 854129f: Discover idle Firefox startup caches on macOS, verified Electron partition and Package Registry Manager browser cache leaves, and Cargo outputs in immediate cached source checkouts.

## 0.40.0

### Minor Changes

- c369f7d: Recognize AI caches, Playwright artifacts, macOS GPU and wallpaper caches, stale OpenCode workdirs, old Meta Sovereign runtimes and LocalSR downloads. Report persistent application state separately from cleanup candidates.

## 0.39.0

### Minor Changes

- e16bc05: Show mounted local drives in scan and usage reports. Add `--all-drives` to search them together and report capacity and reclaimable space per drive.

## 0.38.0

### Minor Changes

- Add project-only scans, recognize marked Chromium and application caches and generated JS and Electron builds, and identify items in blocked.other. Keep filesystem permission skips as nonfatal notes with --ignore-unreadable.

  Show every checked removal path and its allocation in cleanup previews. Explain scan permission gaps and itemize blocked candidates when no tier can reclaim space. Refresh cached plans when unreadable-process handling changes and report Linux swap with kernel-specific advice.

## 0.37.0

### Minor Changes

- e07e39f: Add `dss view [report]`: serve a scan report in a browser from a
  loopback-only local server, with a bundled demo report when no path is
  given and `--no-open` to print the URL without opening a browser.

## 0.36.0

### Minor Changes

- 68273ec: Add `dss registries` for apt source diagnosis and repair (#79, #80, #81):
  read-only detection of missing, disabled and orphaned sources, plan
  preview with official regeneration, verified vendor restores and backup
  restores, and root-only application with backups, audit and
  `apt-get update` verification.

## 0.35.0

### Minor Changes

- 0353bf3: Scan and clean Pixi and Homebrew: the rattler download cache and Homebrew
  caches/logs are safe-tier, while `~/.pixi` and the Homebrew prefix are
  moderate-tier behind `--remove-pixi` / `--remove-homebrew`, held while the
  manager runs, with an up-front check for root-owned prefixes. `--clean-shell-config`
  removes the pixi/brew PATH and shellenv lines from shell config files with a
  backup of each file, previews the exact lines in a dry run, and records the
  backups in the audit.

## 0.34.0

### Minor Changes

- 6bcd975: Detect installed software for consent-based cleanup (#73, #80, #81):
  JetBrains Toolbox builds, the Steam client library and launcher links,
  global pip packages, orphan VS Code user data and rustup snap toolchains.
  Every reason names the official uninstall path first, and the interactive
  confirmation shows it before asking.

## 0.33.0

### Minor Changes

- 6b13476: Add `dss gaps` (#74): report unrecognised disk usage above `--gap-min-size`
  (default 100M) in Links Notation or `--json`, classified by path markers,
  with opt-in `--create-issue` filing of a redacted, deduplicated issue via
  `gh`.

## 0.32.0

### Minor Changes

- 70188a9: Read options from Links Notation configuration files (#76): `-c/--configuration FILE` (.lenv or .lino), cwd `.lenv` and `.lino`, and `DSS_*` environment variables, with CLI flags always winning. Consent flags stay CLI-only so config files cannot enable deletion. `dss options` prints every configurable option with its environment alias and default.

## 0.31.0

### Minor Changes

- 0c8bcfd: Reports, audits and usage now print as Links Notation by default (#76):
  `dss scan`, `dss clean` and `dss usage` emit the readable `( )` block form
  described in docs/links-notation.md, and operational notes (audit-log
  location, next-step hints) move to stderr so stdout stays a single
  parseable document. `--json` output is unchanged.

## 0.30.0

### Minor Changes

- d4e2a49: Add a Links Notation serializer for reports (#76): `reportToLino` renders
  any JSON-safe report as Links Notation `( )` blocks -- the readable form
  used across the Associative Tech Stack -- and `reportFromLino` parses it
  back, with round-trip tests covering escaping and deep nesting. `--json`
  output is unchanged; the default-output switch follows in a later change.
  See docs/links-notation.md for the grammar.

## 0.29.1

### Patch Changes

- e2e36bb: Run the CI test matrix on Bun only. Node.js and Deno are removed from the
  test matrix so pull requests get faster, more reliable feedback on every
  operating system. `npm run test:node` and local `deno test` runs remain
  available as optional fallbacks, and the lockfile policy is unchanged. The
  guard tests and the testing documentation are updated to match.

## 0.29.0

### Minor Changes

- cc5c0ea: Size the background worker pool to the physical core count (#75). Scan,
  measure and file-stat phases no longer use fixed limits: the pool defaults
  to real CPU cores (hyper-threaded siblings counted once), `--jobs`/`--workers`
  overrides it and `--jobs 1` forces serial work. `dss usage` walks run inside
  the same pool. The effective worker count appears in the report `jobs` field
  and the TIMINGS section.

## 0.28.0

### Minor Changes

- 5834051: Report a VS Code extension tree left behind when VS Code is not installed as a
  moderate-tier leftover (`--remove-vscode-extensions`, with a deletion-time
  recheck), skip the full re-scan when an intact `--report`/`--from` JSON is
  provided while still revalidating edited reports, and stop unreadable root
  processes such as `systemd` from blocking user-owned caches.

## 0.27.0

### Minor Changes

- Keep main CI green after the regenerable-data release: install `unzip` before
  `setup-bun` in the Playwright preview-image container, and give the Bun/macOS
  test leg a 420s budget within the existing 70% backstop allowance.

  Complete regenerable-data detection: scope unreadable-process uncertainty to
  ownership, arguments and daemon storage and add `--ignore-unreadable` (#65);
  report obsolete VS Code extension versions from `.obsolete` (#66); cover
  HuggingFace, thumbnails, vscode-cpptools, TabNine, Helm and the Firefox Snap
  cache (#67); and label Linux swap as kernel-managed (#68).

## 0.26.0

### Minor Changes

- 5ba2be1: Make Bun the default runtime and package manager with pinned reproducible installs and explicit Node.js fallbacks. Exclude Chromium APFS code-sign clones with unverified exclusive allocation from reclaimable totals. Label estimated cleanup attribution and show observed filesystem available-space changes separately, warning about material differences.

## 0.25.1

### Patch Changes

- b4ab903: Recognize abandoned hive-mind log upload staging directories with the existing moderate-tier activity and liveness checks. Offer stale GitHub CLI run-log archives at the safe tier, protect them while gh runs, and include the Windows cache layout while preserving unrelated cache and authentication files.

## 0.25.0

### Minor Changes

- 23a05e8: Find two more regenerable caches: the cache folders inside Playwright MCP browser profiles, whose cookies and saved logins are never touched, and pnpm's registry metadata cache.

## 0.24.0

### Minor Changes

- 396220f: Scans report more of what they find. A `node_modules` without a `package.json` or lockfile now appears as a blocked item instead of vanishing from the report. The default scan budget grows to ten minutes so project search finishes on large disks (`dss emergency` keeps two minutes). Tier headings no longer count nested items twice, and a new `NOTES` section (`notes` in JSON) names the toolchain versions kept and says when Docker could not be inspected.

## 0.23.1

### Patch Changes

- 3593420: Writable-layer cleanup audit is hard-link aware: the authoritative upperdir before/after measurement lists device/inode identities and credits as freed only blocks whose every link is inside the deletion set. Blocks retained by an outside hard link are no longer reported as physically freed; measured results are marked `freedAccounting: 'hardlink-aware-measurement'` and bare path deltas `'path-delta'`.

## 0.23.0

### Minor Changes

- Recursive container scans honor requested roots: `--container-root PATH` (`containerRoots`) sets project roots inside every scanned container at any Docker depth, and host roots that exist inside a container join its defaults. The same roots reach the traversal policy and project discovery. Every environment now reports its effective `scope` (roots with source and status, max depth, exclusions, pruned mounts) and the text report names requested roots that were absent, inaccessible, pruned, excluded or not searched.

  Hard-link aware sizes: items report physically reclaimable bytes, with `allocatedBytes` and `sharedBytes` when links outside the item keep blocks allocated. Each inode is counted once across a selected deletion set, and the audit records `sharedBytes` and marks link-aware estimated `freedBytes`.

  Add explicit macOS app bundle removal through native Trash with process checks,
  dry runs and audits. Report possible app leftovers separately from user data,
  without automatically deleting either category.

## 0.22.1

### Patch Changes

- 9479acd: Keep a `node_modules` folder that holds data no package manager installs, naming each such entry and its size, at scan time and right before deletion.

  Let `clean` and `emergency` delete on a full disk: an audit log that does not fit is reported as not written and written as soon as deletions free space.

  Keep everything inside a live Claude Code session scratchpad until the session and its transcript stay idle for the inactive window, at scan time and right before deletion.

  Show the dss run among swap holders as `(this dss run)` and never name it as a process to quit.

  Name what fills a directory of many small entries in `dss usage` by name pattern, with their count and total size.

  Offer rotated app logs in `~/Library/Logs`, Crashpad reports left unsent for 30 days and the GitHub CLI run-log cache in the moderate tier.

## 0.22.0

### Minor Changes

- a63f8ca: Add `dss usage`, which shows where the space of a whole volume goes (largest directories and files, what dss can free or has blocked inside each, APFS volumes, snapshots and unread space), list APFS clones that share their blocks with an installed app under `SHARED WITH INSTALLED APPS`, search Git worktree folders at full depth, keep per-app macOS Library folders while a process of the owning app runs, name the process and app holding a busy path, group blocked space by the condition that frees it in a `WARNING:` line and a `FREEABLE ON CONDITIONS` section, scan again when a process that blocked items has exited, warn when a clean plan rests on an incomplete scan, and collapse access errors inside directories this user cannot enter into one line.

## 0.21.0

### Minor Changes

- Keep a Chromium code-sign clone while any process runs its hard-linked main executable, under the installed path or the clone's, at scan time and right before deletion; a clone that still shares its blocks with the installed app reports no reclaimable space.

  Warn when swap grows, nearly fills, or outgrows the free disk space, naming the processes holding the memory and how much each grew since earlier scans (with Linux `VmSwap` support), and offer Git clones in temporary directories as safe once every worktree is clean and `git ls-remote` shows the remote still holds every local commit.

  Keep a Playwright browser revision while an installed Playwright package recorded in the registry's `.links` still launches it (rechecked right before deletion), offer Playwright installs and downloads left in temporary directories, offer unused nvm Node versions while naming the global packages they take with them, and limit Telegram downloaded media to the cloud files Telegram downloads again, never its media database or files the user sent.

## 0.20.0

### Minor Changes

- Clean every installed Chromium on-device AI model, including the current
  version and the classifier model, in Chrome, Chromium and Edge. The browser
  downloads a model again when a page uses its built-in AI; a loaded model or a
  download in progress keeps it in place.

  Keep a Claude Code version while its lock file names a running session or
  cannot be read, and recheck locks, globally installed packages and other
  version blockers right before deleting a toolchain version.

  `--only` also targets a single item by its id and the items inside a path or
  matching a glob. A run limited to global cache rules or their items scans only
  those rules and skips project discovery.

  A run limited to toolchain version rules, such as `--only claude-code-versions`,
  scans only those rules and skips project discovery.

## 0.19.0

### Minor Changes

- fcaba94: Clean application downloads that are fetched again on demand: Chrome bundle
  clones left by exited browsers, superseded Chrome on-device models, Google
  Updater installers, Chrome extension archives, ChatGPT Atlas and Codex app
  caches, Electron and electron-builder archives, the Bun transpiler cache,
  Docker Desktop and Warp staged updates, Zed language servers, tree-sitter
  toolchains, Codex plugin staging, the Clang module cache, VS Code webview
  cache storage and processed Crashpad reports.

## 0.18.0

### Minor Changes

- 2c706f1: Treat every regenerable project directory as `safe` regardless of how recently
  the project was used, and block it only while something uses it. Detect
  processes that keep a directory on their `PATH`, stop a long-running Bun script
  or Codex daemon from blocking caches they do not use, prune old Codex daemon
  releases, resolve partial nvm pins to the newest matching install, keep Node.js
  versions that hold user-installed global packages, inspect Git safety in linked
  worktrees and submodules, and report per-phase scan timings.

## 0.17.0

### Minor Changes

- a518d7b: Reuse recent authenticated scans, stream safe global-cache cleanup before project discovery, and stop emergency scans as soon as the free-space goal is met. Add bounded discovery, persistent directory and size indexes, separate candidate/sizing progress counters, and macOS swap diagnostics while retaining fresh deletion checks.

## 0.16.0

### Minor Changes

- dddd5f6: Batch remote filesystem operations, add scan budgets and partial reports on
  cancellation, discover containerd upperdirs, batch safe container deletions with
  allocated-byte accounting, and retry process inspection by owner while reporting
  blocked sizes and environment hints.

  Find version-manager download caches and idle semver baseline builds, honor
  configured cache roots, and watch host task health within its mount namespace.
  Preserve scan and interrupted cleanup pre-scan reports when audit storage is
  unwritable, and avoid root-owned default state under another user's home.

## 0.15.2

### Patch Changes

- 841a999: Fix the remaining CI/CD false positives, false negatives and warnings: tests that cannot run on a runner are reported as skipped with the reason instead of passing vacuously or vanishing from the summary, the Deno leg runs with `-A --parallel`, the pedantic zizmor pass runs online and triggers on every file it reads, jscpd 5 receives the comment-skipping setting it understands, the example app reviews its locked install scripts, and release logs no longer warn about `deno.lock` or print the changeset publish output twice.

## 0.15.1

### Patch Changes

- 2f4744b: Fix CI/CD false positives, false negatives, warnings and errors: release-preflight now proves npm trusted publishing with the OIDC package exchange, releases wait for every check (including the Docker-in-Docker job) and refuse to run after a failed or cancelled job, registry verification tolerates CDN lag, PR guards compare against a verified merge base, audit findings are cleared by upgrading Changesets, jscpd and lint-staged, and non-blocking advisories are reported as a notice. Runner images and workflow tools are pinned, CodeQL scans only shipped code, a missing GitHub release is recovered for a version already on npm, the link checker re-checks transient failures and no longer warns about an empty HTML glob, deno.lock is kept in step with package.json, and skipped tests name the real reason.

## 0.15.0

### Minor Changes

- 1613aa2: Protect running package tools, expand safe application caches, respect scan boundaries and exclusions, and bound container writable-layer inspection with honest unknown-size reporting.

## 0.14.1

### Patch Changes

- Tests: the repository URL check no longer reads the environment under Deno, which runs the suite without env access.

  The repository moved to link-foundation/disk-space-saviour: package metadata and the example app link to the new location, so npm provenance matches the repository that publishes.

## 0.14.0

### Minor Changes

- Make Docker cleanup reports resilient to size-query races and count writable-layer cache bytes separately from immutable image data. Improve process matching, privileged read-only liveness inspection, per-hash npx protection, stopped-container Git inspection and recovery-ref recognition. Add aged isolation-log, sanitized-upload, Claude Code and Copilot CLI cleanup candidates, direct opam download-cache removal, investigation-hold age controls, and complete scan audits with grouped hints and watched processes.

  Release: npm publishes only through trusted publishing. The workflow no longer reads an `NPM_TOKEN` secret, the credential preflight requires the OIDC permission and flags any npm token, and the first-publish guidance points to package-registry-manager instead of a token.

## 0.13.1

### Patch Changes

- 75e3ef6: CI: the audit gate names the closest fixed release (an upgrade within the same major) and requires it to be newer than every installed copy; release verification asks npm for uncached answers and waits about five minutes, so a successful publish is no longer reported as failed; the example app takes the Capacitor 7.6.9 and source-map-js 1.2.2 security fixes.

## 0.13.0

### Minor Changes

- 74c7b55: Clean HTTP and compiled-code caches of Edge, Brave, Opera and Opera GX, Vivaldi, Arc, Naver Whale, 360 and QQ Browser, and the Firefox forks LibreWolf, Waterfox, Zen and Floorp, plus Chromium on Windows. CI: the npm audit gate fails only on high or critical advisories that a newer release fixes and reports the rest as warnings; the example app takes the http-cache-semantics fix; preview images wait for the report heading instead of a template leftover.

## 0.12.0

### Minor Changes

- Add `disk-space-saviour` (`dss`): a CLI and library that safely reclaims disk
  space. `dss scan` reports caches and build outputs of 20+ ecosystems, version
  managers, browser/IDE/AI caches, agent snapshots, system logs and forgotten
  projects, and recurses into Docker: host daemons, running containers (scanned
  through `docker exec`, never stopped), stopped containers (inspected with
  `docker cp`, git-verified, never removed without confirmation) and nested
  Docker-in-Docker daemons. `dss clean --tier safe|moderate|aggressive` deletes
  with liveness and git re-checks before every item, and `dss emergency --free
20G | --until 80%` escalates tiers until the goal is met. Every run writes a
  JSON audit log.

  Liveness detection matches tools by executable name as well as process name,
  so a Node.js tool whose main thread is renamed (for example `MainThread`) is
  still seen as running. A Docker-in-Docker CI job (`npm run test:dind`) checks
  recursion two daemons deep, cleaning inside running containers, and the
  approval, Git and log-backup rules for stopped containers.

  Open files are matched through symlinks (a scan of `/var/...` sees files that
  `lsof` reports under `/private/var/...` on macOS), and process working
  directories are read with `lsof` on macOS, so a tool running elsewhere does not
  block a project it is not using.

  The Security workflow checks that the repository's dependency graph is enabled
  before the dependency review. When it is disabled, the review is skipped with a
  warning that links to the setting, and `npm audit` still fails on high-severity
  advisories in every lock. Before, every pull request failed on this setting.

  Fix every open CI correctness and resilience issue in the pipeline: scope the
  Docker buildx cache, retry transient fetch and download failures, make the
  budget wrapper escalate to SIGKILL, add a terminal status gate to every
  workflow with supersede detection, verify the husky install, make the jscpd
  gate analyse real files, guard the package manager declaration, turn on
  command-stream errexit, gate staged formatting before release commits, add
  release-preflight credential checks, and sweep zizmor/actionlint/persisted
  credentials/link-recheck fixes across the workflows.

  Find more regenerable data on developer Macs. New rules cover app updates
  staged by Sparkle and Squirrel (ShipIt), Chrome, Yandex Browser and Firefox
  HTTP caches, the Discord cache, Cursor, Windsurf and Qoder caches, the
  TypeScript type acquisition cache, the rust-script cache, old playwright-go
  drivers, Claude Code MCP logs and abandoned Codex runtime installs. Each
  browser and updater has its own busy check, so a running Chrome does not hold
  back the Firefox cache. Browser, editor and Claude Code paths are also listed
  for Linux (`~/.cache`, `~/.config`) and Windows (`%LOCALAPPDATA%`, `%APPDATA%`).

  Extension folders of VS Code forks (`.windsurf`, `.codeium`, `.qoder`, `.kiro`,
  `.trae`) are no longer searched for projects: their bundled `node_modules`
  were reported as removable, and deleting them breaks the extension.

  Restore the `cargo-superseded` rule and prune Rust leaf artifacts while cargo runs, keeping library artifacts. `dss clean` watches PID 1, agents and build tools in every environment and stops cleaning it when one of them disappears. Stopped containers show their owning session, task URL, exit code, OOM flag and end time; containers kept for investigation are removed only with `--remove-container ID`. Unused tagged images show size, creation date and last user, and are removed only with `--remove-image REF` or an interactive yes per image; `--remove-unused-images` is rejected.

  List the browser HTTP caches, VS Code fork caches, Discord cache and staged
  macOS app updates in the README's coverage summary.

  Fix the release job: the formatting check before the release commit no longer
  passes the changesets that `changeset version` deleted to prettier, which
  failed on the missing files and stopped every release.

  The `bin` paths in `package.json` drop the leading `./`, so `npm publish` no
  longer warns that the `dss` commands were "invalid and removed" (npm only
  normalized them; the commands were always installed).

  Report fixes from #7: `dss docker scan` lists a layer shared by several
  images and tags once, with every tag on one line; the summary counts items
  that need `--remove-image` or another explicit consent as `needs explicit
consent` instead of adding them to the tier totals; and a container is no
  longer labelled with a session taken from a counter or flag such as `1`.

  Recheck Git, liveness, Docker mounts, browser revisions, and saved scan reports before cleanup. Protect uncommitted work in stopped containers and agent snapshots, and limit emergency cleanup to the target filesystem.

  Make protected-branch release fallbacks wait for real pull-request checks with
  a dedicated automation token, and pin every Linux CI job to Ubuntu 24.04.

  Harden CI verdicts, Docker manifest publication, timeout cleanup, broken-link
  rechecks, and contributor-authored workflow logs, and refresh vulnerable
  transitive development dependencies.

## 0.11.30

### Patch Changes

- 8b129f9: Recognise npm's E409 "Cannot publish over previously staged version" wording as an already-published conflict in `publish-retry`, so a release that reached the registry verifies instead of failing the job.

## 0.11.29

### Patch Changes

- 0cd60b8: Bound the use-m CDN fetch with a per-attempt deadline and a retry, and report a load failure from the script that needs it.

  `loadUse()` fetched `https://unpkg.com/use-m/use.js` with a bare `fetch()`, so a CDN blip surfaced as `TypeError: fetch failed` — a message naming neither the CDN nor the URL — and a connection that was accepted but never answered was bounded only by undici's 300 s `headersTimeout`. Each attempt now carries a 15 s deadline enforced by an `AbortController`, a failed attempt is retried up to three times with exponential backoff (51 s worst case), and the final error names the URL, the attempt count and the underlying reason, keeping the original failure as its `cause`.

  The seven release scripts that loaded these modules at module scope now go through `scripts/bootstrap-dependencies.mjs`, which prints a GitHub `::error::` annotation and writes the fallback outputs the workflow reads — `published=false` for `publish-to-npm.mjs`, `version_committed=false` for `version-and-commit.mjs` — so a CDN outage no longer leaves a job with an empty `GITHUB_OUTPUT` and a loader stack.

## 0.11.28

### Patch Changes

- Configure the release and merge-simulation commit author as `41898282+github-actions[bot]@users.noreply.github.com` in `scripts/version-and-commit.mjs` and `scripts/simulate-fresh-merge.sh`, so those commits are attributed to the `github-actions[bot]` account and no longer require an extra approval under rulesets with `require_extra_approval_for_unattributed_changes`.

  Add a scheduled fail-closed high-severity audit for every committed npm lock.

  Ignore successful redirects when checking Lychee reports for broken links.

  Lint the workflows themselves: a new `workflows` check runs `actionlint` (from the Docker image that bundles shellcheck) and `zizmor`, and the findings they reported are fixed — the manifest digest list is built as an array, the packaging retry logs its attempt number, the npm wait passes the release version through the environment, and third-party actions are pinned to commit hashes.

  Fail the web archive check on lychee errors that have no http(s) URL

  `scripts/check-web-archive.mjs` only extracted `http(s)` links from the lychee
  report, so errors such as a missing local file or an unresolvable root-relative
  link were silently dropped. When those were the only errors the script printed
  "No broken URLs found" and set `all_archived=true`, masking a failing lychee
  run. The parser now matches the status marker instead of the URL and splits the
  results into archivable URLs and links the Wayback Machine cannot answer; the
  latter are annotated as errors and force `all_archived=false` with exit code 1.
  Adds regression tests over a captured lychee report fixture.

  Compare change detection paths package-relative so the ignore list (`examples/`, `.changeset/`, `experiments/`, `dev/log/`, `docs/case-studies/`) also matches in the multi-language layout, and stop reporting other languages' files as JavaScript code changes.

  Publish Docker images for both amd64 and arm64 using native runners and a multi-architecture manifest.

  Suppress the reviewed DEP0005 warning from the Docker manifest artifact download step.

  Land the release version bump through a pull request when a repository ruleset declines the direct push to `main`, and stop reporting a GH013 rule violation as a lost push race.

  Give long CI steps their own execution budget so an overrun reports `failure` instead of `cancelled`.

  Fail broken-link checks until archived replacements are applied to dead links.

  Load `command-stream` and `lino-arguments` through a shared use-m interop shim so the release scripts work on Node 24.

  Node 22.12+ adds a synthetic `module.exports` named export to CommonJS namespaces whose names cannot be inferred, which stops use-m from unwrapping the callable default. Destructuring `$` off the result therefore yields `undefined` and every release script fails with `TypeError: $ is not a function` on the Node 24 runners the workflows request. `scripts/use-module.mjs` normalises the namespace, reports the HTTP status when `use.js` cannot be fetched, names the observed keys when no callable export is found, and traces the resolved shape under `CI_SCRIPTS_DEBUG=1`.

  Report why `scripts/wait-for-npm.mjs` could not confirm a release. The check
  queries the npm registry over HTTP and returns `{ available, status, httpStatus,
url, error }`, so an HTTP 404 ("not published") is distinguished from an
  unanswered probe (5xx, rate limit, proxy, DNS). Every attempt logs its outcome,
  and an unanswered probe no longer claims the version "did not become available
  on npm" — it says the publish status is unknown and points at the registry URL
  to check. The step also exposes an `npm_check_status` output.

## 0.11.27

### Patch Changes

- 53519f1: Report release pipeline timeout cancellations as visible failures on the default branch.

## 0.11.26

### Patch Changes

- 328d858: Add CodeQL analysis for JavaScript and GitHub Actions plus high-severity dependency review for pull requests.

## 0.11.25

### Patch Changes

- 8af8547: Require successful lint and test quality gates before manual releases can publish.

## 0.11.24

### Patch Changes

- dd8a969: Reject unsupported keys in generated workflow concurrency blocks.

## 0.11.23

### Patch Changes

- e73716a: Harden workflow inputs, checkout configuration, and deployment concurrency.

## 0.11.22

### Patch Changes

- d0b42fa: Keep excluded-directory changes from activating change-gated CI jobs on pull
  requests and direct pushes.

## 0.11.21

### Patch Changes

- 5bf9619: Quote the fresh merge base ref to prevent shell word splitting.

## 0.11.20

### Patch Changes

- dfd681f: Report ESLint warnings only on lines changed relative to the base branch, so unchanged findings such as `local/no-changelog-comments` stop repeating on every run. Errors are still reported for all files.

## 0.11.19

### Patch Changes

- 8608672: Split publish and verification failure domains in `publish-to-npm.mjs`: verification now polls the npm registry with exponential backoff, and a verification miss no longer re-runs `changeset publish`.

## 0.11.18

### Patch Changes

- 6b3289a: Build the Dockerfile on pull requests via a new `docker-build` job, so a broken image fails the pull request instead of only surfacing after the package is published. The build uses `push: false` with `load: true` (works for fork pull requests, which have no registry credentials) and the GHA layer cache. Repositories without a Dockerfile skip the job automatically.

## 0.11.17

### Patch Changes

- ebaa52a: Add a least-privilege top-level `permissions: contents: read` block to `release.yml` and `links.yml` so jobs no longer inherit the repository default `GITHUB_TOKEN` scope, with write access escalated only on the publishing jobs.

## 0.11.16

### Patch Changes

- 1349837: Suppress the Git default-branch hint during release workflow checkout.

## 0.11.15

### Patch Changes

- f04c820: Quiet release logs by checking npm package versions through the registry HTTP API and removing deprecated setup-node `always-auth` config before publish-job npm commands run.

## 0.11.14

### Patch Changes

- 63b31c3: Harden generated preview-image pushes against main branch non-fast-forward races.

## 0.11.13

### Patch Changes

- Add a warning-level ESLint rule for changelog-style comments and strings.

  Detect code changes from real merge commits pushed to main with the first-parent
  merge diff while preserving pull request synthetic merge behavior.

## 0.11.12

### Patch Changes

- 89fb151: Ignore stray Markdown files when checking for pending changesets.

## 0.11.11

### Patch Changes

- d2e3932: Require exact changelog version headers when extracting GitHub release notes.
- e7356e9: Fail release-time changeset merging when any pending changeset is malformed.

## 0.11.10

### Patch Changes

- 9915756: Auto-detect single-language versus `js/` monorepo layouts when naming GitHub
  releases, namespace multi-language JavaScript tags as `js_v<version>`, and
  normalize prefixed tags before linking npm version badges.

## 0.11.9

### Patch Changes

- 49a8205: Add a post-publish smoke test that installs the just-published npm package in a clean project and verifies its entry points.

## 0.11.8

### Patch Changes

- 391530e: Skip the slow CI test matrix for pull requests that only touch non-code files.

## 0.11.7

### Patch Changes

- 674f9ce: Fix npm release path for brand-new packages (issue #77):
  - `publish-to-npm.mjs` now classifies authentication / registry-configuration
    failures (404/401/403, `access token expired`, `ENEEDAUTH`, etc.) as
    non-retryable and fails fast with actionable guidance instead of retrying
    `MAX_RETRIES` times and hiding the real cause behind a generic error.
  - The `release` and `instant-release` publish steps now pass an optional
    `NODE_AUTH_TOKEN` sourced from `secrets.NPM_TOKEN`, providing a first-publish
    bootstrap path. OIDC trusted publishing remains the steady-state mechanism;
    the token is only needed for the very first release of a new package.

## 0.11.6

### Patch Changes

- 8ca3e32: Harden the `publish-dockerhub` buildx boot against transient Docker Hub registry outages. A new reusable `setup-buildx-resilient` composite action pre-pulls the pinned `moby/buildkit` image with retries and a `mirror.gcr.io` pull-through fallback, then boots buildx with the driver image pinned to the locally cached copy so a `registry-1.docker.io` blip no longer fails the publish job (issue #75).

## 0.11.5

### Patch Changes

- 312a2fe: Add a `concurrency` block to the Broken Link Checker workflow (`links.yml`) so redundant runs are cancelled on new commits, consistent with the other workflows in the template.

## 0.11.4

### Patch Changes

- 35696cc: Cap generated GitHub release notes before creating releases so oversized changelog
  entries link to the full tagged changelog instead of failing GitHub API
  validation.

## 0.11.3

### Patch Changes

- a8e4030: Run the preview screenshot regeneration workflow inside the official Playwright container to avoid stalled Chromium downloads in CI, and keep the desktop packaging job on Node 20 while verifying package output before artifact upload.

## 0.11.2

### Patch Changes

- aeec4cb: Enforce the 1500-line architecture limit across all JavaScript (`.js`, `.mjs`, `.cjs`) and Markdown (`.md`) files in the `check-file-line-limits` CI gate, lower the documentation limit from 2500 to 1500, and exempt case-study generated-data files explicitly.

## 0.11.1

### Patch Changes

- 8cd0d70: Correct CI workflow concurrency and preview failure artifact handling in the template.

## 0.11.0

### Minor Changes

- e7025ed: Add a release-time `preview-regen` job to `example-app.yml` and a
  `scripts/update-preview-images.mjs` driver that boot the universal example app
  in a headless Chromium via `browser-commander` + Playwright, capture a
  locale × theme matrix of screenshots into `docs/screenshots/example-app/`, and
  commit any drift back to `main` with `[skip ci]`. Adds the matching
  `npm run example:web:preview-images` script.

## 0.10.2

### Patch Changes

- f044604: Document the one-time **Settings → Pages → Source = GitHub Actions** prerequisite for the example app deployment, and note it in a comment above the `pages-deploy` job.

## 0.10.1

### Patch Changes

- ede9f84: Publish the template as the real link-foundation example package and add the globally installable CLI entry point.

## 0.10.0

### Minor Changes

- 5a81a7f: Add a universal React example app with GitHub Pages, Electron desktop, and Capacitor mobile build paths.

## 0.9.0

### Minor Changes

- f23283c: Add an optional Docker Hub publishing path that waits for the exact npm
  package version before tagging Docker images.

## 0.8.6

### Patch Changes

- acccf75: Format GitHub release names as human-readable `[Language] x.y.z` titles while keeping prefixed tag names unchanged.

## 0.8.5

### Patch Changes

- Fail GitHub release creation on unexpected gh api errors and clearly skip releases that already exist.

  Enforce npm and Node.js minimum versions for trusted publishing setup and resolve a supported npm 11 tarball for fallback installs.

## 0.8.4

### Patch Changes

- 031f7cd: Add explicit CI job timeouts and per-test runner timeout limits.

## 0.8.3

### Patch Changes

- bdaa4b7: Derive release script package names from package.json instead of template placeholders.

## 0.8.2

### Patch Changes

- d179bb7: Add warning annotations for files approaching the CI file line limit.

## 0.8.1

### Patch Changes

- f0c69af: Normalize language-prefixed release tags before building npm shields.io badge URLs.

## 0.8.0

### Minor Changes

- 3e45a9c: Add `--tag-prefix` option to release scripts for multi-language repos

  The `create-github-release.mjs` and `format-github-release.mjs` scripts now accept a `--tag-prefix` CLI parameter (defaulting to `v`) that allows users to customize the git tag prefix. This enables use in multi-language repositories where different language packages need distinct tag prefixes (e.g., `js-v1.0.0` vs `rust-v1.0.0`).

## 0.7.3

### Patch Changes

- ae2cc9a: Add self-healing release mechanism that checks npm registry for unpublished versions

## 0.7.2

### Patch Changes

- 9126e16: fix: npm upgrade fallbacks and Node.js 24.x upgrade for CI/CD
  - Upgrade Node.js from 20.x to 24.x in all workflow files (avoids broken npm in Node.js 22.22.2)
  - Add 4-strategy fallback chain to setup-npm.mjs (standard, curl tarball, npx, corepack)
  - Update GitHub Actions to latest versions (checkout v6, setup-node v6, create-pull-request v8)
  - Add case study documentation for issue #33

## 0.7.1

### Patch Changes

- 6916409: Use per-commit diff instead of full-PR diff for CI change detection

## 0.7.0

### Minor Changes

- 983789a: Add CI/CD best practices from hive-mind: fast-fail job ordering, test compilation, file line limits check, secrets detection, documentation validation, extracted fresh merge simulation script, and proper cancellation propagation

## 0.6.0

### Minor Changes

- 8961862: Add automated broken link checker with Web Archive fallback suggestions
  - Add `.github/workflows/links.yml` with lychee-action for link checking in Markdown and HTML files
  - Add `scripts/check-web-archive.mjs` to check broken links against the Wayback Machine API
  - Add `.lycheeignore` for excluding known false-positive URLs (localhost, example.com, etc.)
  - Update `README.md` to document the broken link checker feature
  - Scheduled weekly check (Mondays at 09:00 UTC) to catch links that break over time
  - On PRs, broken links with no Web Archive fallback will fail the check
  - For broken links that have archived versions, provides actionable replacement suggestions
  - On scheduled runs, automatically creates a GitHub Issue with the full broken links report

  Fixes #27

## 0.5.1

### Patch Changes

- e398190: Add comprehensive best practices comparison and improve CI concurrency
  - Add DETAILED-COMPARISON.md with side-by-side analysis of ALL scripts, workflows, and configurations
  - Implement cancel-in-progress for main branch concurrency (hive-mind Issue #1274 fix)
  - Fix max-lines documentation (1500, not 1000)
  - Reference detailed comparison from BEST-PRACTICES.md

## 0.5.0

### Minor Changes

- 66211b5: Add fresh merge simulation to CI/CD to prevent stale merge preview issues
  - Add "Simulate fresh merge with base branch" step to lint and test jobs
  - This ensures PR CI validates the actual merge result, not a stale snapshot
  - Prevents CI failures on main branch after merging PRs that sat open for days
  - Add case study documentation for issue #23 with root cause analysis
  - Add ignore patterns for case study data files in ESLint and Prettier

  See docs/case-studies/issue-23 for detailed analysis of the stale merge preview problem.

  Fixes #23

## 0.4.0

### Minor Changes

- e6c2691: Add multi-language repository support for CI/CD scripts
  - Add `scripts/js-paths.mjs` utility for automatic JavaScript package root detection
  - Support both `./package.json` (single-language) and `./js/package.json` (multi-language repos)
  - Add `--legacy-peer-deps` flag to npm install commands in release scripts to fix ERESOLVE errors
  - Save and restore working directory after `cd` commands to fix `command-stream` library's `process.chdir()` behavior
  - Add case study documentation with root cause analysis in `docs/case-studies/issue-21/`

## 0.3.0

### Minor Changes

- 80d9c84: Add CI check to prevent manual version modification in package.json
  - Added `check-version.mjs` script that detects manual version changes in PRs
  - Added `check-changesets.mjs` script to check for pending changesets (converted from inline shell)
  - Added `version-check` job to release.yml workflow
  - Automated release PRs (changeset-release/_ and changeset-manual-release-_) are automatically skipped

## 0.2.2

### Patch Changes

- 9a12139: Fix CI/CD check differences between pull request and push events

  Changes:
  - Add `detect-changes` job with cross-platform `detect-code-changes.mjs` script
  - Make lint job independent of changeset-check (runs based on file changes only)
  - Allow docs-only PRs without changeset requirement
  - Handle changeset-check 'skipped' state in dependent jobs
  - Exclude `.changeset/`, `docs/`, `experiments/`, `examples/` folders and markdown files from code changes detection

## 0.2.1

### Patch Changes

- 55aef41: Make Bun the primary runtime choice throughout the template
  - Update all shebangs from `#!/usr/bin/env node` to `#!/usr/bin/env bun` in scripts, experiments, and case studies
  - Update README.md to prioritize Bun in all sections (features, development, runtime support, package managers, scripts reference)
  - Update examples to list Bun first
  - Bun now described as "Primary runtime with highest performance" and "Primary choice" for package management
  - Maintains full compatibility with Node.js and Deno

## 0.2.0

### Minor Changes

- d3f7fcd: Improve changeset CI/CD robustness for concurrent PRs
  - Update validate-changeset.mjs to only check changesets ADDED by the current PR (not pre-existing ones)
  - Add merge-changesets.mjs script to combine multiple pending changesets during release
  - Merged changesets use highest version bump type (major > minor > patch) and combine descriptions chronologically
  - Update release workflow to pass SHA environment variables and add merge step
  - Add comprehensive case study documentation for the CI/CD improvement
  - This prevents PR failures when multiple PRs merge before a release cycle completes

## 0.1.4

### Patch Changes

- e9703b9: Add ESLint complexity rules with reasonable thresholds

## 0.1.3

### Patch Changes

- 0198aaa: Add case study documentation comparing best practices from effect-template

  This changeset adds comprehensive documentation analyzing best practices from
  ProverCoderAI/effect-template repository, identifying gaps in our current setup,
  and providing prioritized recommendations for improvements.

  Key findings include missing best practices like code duplication detection (jscpd),
  ESLint complexity rules, VS Code settings, and test coverage thresholds.

## 0.1.2

### Patch Changes

- 2ea9b78: Enforce strict no-unused-vars ESLint rule without exceptions. All unused variables, arguments, and caught errors must now be removed or used. The `_` prefix no longer suppresses unused variable warnings.

## 0.1.1

### Patch Changes

- 042e877: Fix GitHub release formatting to support Major/Minor/Patch changes

  The release formatting script now correctly handles all changeset types (Major, Minor, Patch) instead of only Patch changes. This ensures that:
  - Section headers are removed from release notes
  - PR detection works for all release types
  - NPM badges are added correctly

## 0.1.0

### Minor Changes

- 65d76dc: Initial template setup with complete AI-driven development pipeline

  Features:
  - Multi-runtime support for Node.js, Bun, and Deno
  - Universal testing with test-anywhere framework
  - Automated release workflow with changesets
  - GitHub Actions CI/CD pipeline with 9 test combinations
  - Code quality tools: ESLint + Prettier with Husky pre-commit hooks
  - Package manager agnostic design

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
