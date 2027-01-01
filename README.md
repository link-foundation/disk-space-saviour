# disk-space-saviour

`dss` finds and safely deletes regenerable disk usage: package manager
caches, build outputs, forgotten dependency folders, old toolchain versions,
agent and browser caches, system logs, and Docker data. That includes caches
inside running containers and in nested Docker-in-Docker daemons. It is a
command line tool and a JavaScript library (`scan()` → report,
`clean(report)` → audit log).

## Why

Build machines and AI agent hosts fill their disks with data that can be
rebuilt: `node_modules`, `target/`, `~/.cache`, Docker layers and caches left
inside long-lived containers. Deleting this data by hand is risky, because
the same folder may belong to a build that is running right now or to a
container holding unpushed work. Ordinary cleanup targets regenerable data. It
checks liveness and Git state again right before each deletion, and it never
deletes anything unless you ask it to.

Bun is the default runtime and package manager; Node.js 22.0.0 or newer is the fallback.
Use the pinned Bun version from `.bun-version` for development and CI. See
[the runtime and accounting policy](docs/bun-and-space-accounting.md) for Node
fallback commands, lockfiles, publishing exceptions, and APFS limitations.

## Quick Start

```bash
bunx --bun disk-space-saviour scan          # report only, never deletes
bunx --bun disk-space-saviour clean         # plan for the safe tier (dry run)
bunx --bun disk-space-saviour clean --yes   # delete the safe tier
bunx --bun disk-space-saviour clean --tier moderate --yes
bunx --bun disk-space-saviour emergency --free 20G --yes
bunx --bun disk-space-saviour docker scan --recursive
```

The remaining examples use `dss` as shorthand. For a persistent install, use
`bun install -g disk-space-saviour`; its compatibility shim uses Node. Use
`bunx --bun disk-space-saviour` to select Bun explicitly.

Example (`dss scan ~/work` on two projects):

```
disk-space-saviour scan of host (build-01) in 3.7s (report only, nothing was deleted)
/: 75.8 GiB free of 193 GiB (61% used)

SAFE  2 items, 7.6 MiB
     4.8 MiB  cargo-target  /home/me/work/api/target
     2.9 MiB  node-modules  /home/me/work/web/node_modules

Reclaimable (cumulative): safe 7.6 MiB · moderate 7.6 MiB · aggressive 7.6 MiB; blocked 0 B
Audit log: /home/me/.local/state/disk-space-saviour/audit/dss-scan-2026-09-26T00-31-05-432Z-232874.json
Run `dss clean --tier safe` to see the plan, add --yes to delete.
```

`dss clean` without `--yes` asks on a terminal. When nobody can answer
(CI, agents, pipes), it prints the plan, deletes nothing, and says
`Dry run: pass --yes to delete non-interactively.` The preview lists each
direct removal path and its allocated size. The estimated reclaimable total
accounts for hard links. For native cleanup it shows the command that would
run. The preview goes to stderr alongside structured Links Notation on
stdout. Add `--json` to get the report or audit log as JSON (`dss scan --json`).

## Commands

```
dss scan [paths...] [--docker] [--depth N] [--json]      # report only
dss clean [paths...] --tier safe|moderate [--yes] [--older-than 1h]
dss emergency --free 20G | --until 80% [--path /] [--yes]
dss docker scan|clean [--container ID] [--recursive]
dss usage [paths...] [--min-size 1G] [--json]            # where space goes
dss registries [--repair] [--yes] [--restore-from DIR]   # apt source health
dss view [report.json] [--no-open]                       # browser viewer
```

| Exit code | Meaning                                  |
| --------- | ---------------------------------------- |
| 0         | success (a dry run counts as success)    |
| 1         | error, or at least one deletion failed   |
| 2         | usage error                              |
| 3         | `dss emergency` could not reach its goal |

Run `dss --help` for every option. The most useful ones:

- `--only NAME|ID|PATH` limits a run to an ecosystem, rule or kind
  (`--only rust`, `--only npm-cache`, `--only docker-stopped-container`), a
  single item by its JSON `id`, or the items inside a path or matching a glob
  (`--only ~/Library/Caches/Codex`, `--only '**/Crashpad/*'`). A path never
  widens to the item holding it. When every entry names a cache or
  toolchain version rule or one of its items, only those rules are scanned,
  so `dss clean --only openai-app-caches --yes` takes seconds.
- `--exclude PATH|GLOB` prunes matching paths and descendants before reading
  them. Patterns containing separators match full paths and their ancestors;
  other patterns also match ancestor basenames.
- `--ignore-unreadable` skips the uncertainty check for processes whose open
  files dss cannot inspect (root daemons when dss runs as a normal user).
  Ownership, command arguments, open files of readable processes, daemon
  storage and Git state still block deletion. Scans report inaccessible
  paths separately. With this flag, filesystem permission failures
  (`EPERM` and `EACCES`) move from `errors` to `notes`. Counts of private
  directories skipped remain in `notes`. These skips alone give exit 0.
  Other scan errors still give exit 1. Inspect skipped paths with read and
  directory search permissions.
- `--scanner NAME` restricts scanning to `projects`, `global`, `versions`,
  `agents` or `system`.
- `--report FILE` limits cleaning to items in a saved `dss scan --json`
  report. `--from FILE` also accepts an audit JSON containing the full report.
  Reports written by `scan` carry an integrity digest: an intact report is
  used as-is without a re-scan, while an edited or older report is revalidated
  before cleaning. `--fresh` forces revalidation. Every deletion still gets
  fresh checks.
- `dss usage` shows where the space of a whole volume goes, including data
  no rule covers. One read-only `du -axk` pass walks the macOS Data volume
  (`/Users`, `/Applications`, `/private`, `/opt`, ...) or `/` on Linux, or
  the given paths, staying on their filesystem. It prints a tree of the
  largest directories (1% of the walk and up, or `--min-size`), the largest
  files, and for each directory what the latest dss scan or clean found
  inside it (`[dss: 1.2 GiB freeable, 3.4 GiB blocked]`). On macOS it adds
  the APFS volumes a walk cannot see (system, VM swap, Preboot, Recovery),
  local snapshots and the part of the Data volume left unread. A directory
  filled by many small entries names what fills it by pattern
  (`T/ms-*  (68523 entries, each under 64 MiB)`). It needs `du`, so it runs
  on macOS and Linux; a full walk takes minutes.
- `dss view [report]` serves a report in a browser from a local server bound
  to `127.0.0.1`, so report contents never leave the machine and viewing works
  offline. With no path it shows a bundled demo report; `--no-open` prints the
  URL and keeps serving without opening a browser. The report is embedded in
  the served page, and a viewer already open on the fixed port takes the new
  report by handoff instead of starting a second server. The GitHub Pages
  example app (`examples/universal-app`) stays available for sharing a report
  you explicitly choose to publish; `dss view` itself never uploads anything.
- Known Chromium APFS code-sign clones have unverified exclusive allocation.
  They contribute 0 B to reclaimable totals and are kept, even when executable
  inodes differ or the installed app is missing. `APFS CLONES (SHARING UNVERIFIED)`
  and usage hints show their apparent size and the uncertainty: `du` counts
  shared extents in full. An executable inode comparison cannot measure a bundle's
  exclusive blocks.
- `node_modules` counts as regenerable only while it holds what package
  managers install: packages, `@scope` folders, `.bin`, lockfile copies and
  tool caches such as `.cache` or `.vite`. Any other data kept there
  (verification runs, captured evidence) blocks the whole directory, and the
  check runs again right before deleting.
- Git worktree folders (`.worktrees`, `worktrees`) restart the project search
  depth, so dependencies of nested worktrees are found below `--max-depth`.
- `clean` automatically reuses a matching scan from the last 30 minutes.
  `--fresh` bypasses this plan and the discovery/size index; `--cache-dir DIR`
  chooses the state location (default `$XDG_STATE_HOME/disk-space-saviour`, or
  `~/.local/state/disk-space-saviour`).

## Tiers

Tiers are cumulative: `moderate` includes `safe`. Regenerable data is never
ranked by how recently it was used: a cache, build output or dependency
directory is `safe` and is held back only while something uses it (see
[Safety](#safety)).

| Tier         | What it removes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `safe`       | Everything regenerable: download, runtime and application caches, idle package-runner entries, old browser revisions, `node_modules`, `vendor`, `target/`, `.venv`, `build/` and similar folders of any project, dangling Docker images and build cache.                                                                                                                                                                                                                                                             |
| `moderate`   | Data that is disposable but not regenerated by a tool: old agent scratch and Telegram downloaded media (secret-chat media may be irreplaceable), unused toolchain versions no process runs from (the item names the global packages it removes; never one holding virtual environments), tagged images and stopped containers (both require explicit consent), installed software behind its consent flag (JetBrains Toolbox builds, global pip packages, orphan editor user data, Pixi and Homebrew installations). |
| `aggressive` | Accepted by `dss emergency` for compatibility; the Steam client library behind `--remove-steam-data`, where games, Proton prefixes and non-cloud saves are lost.                                                                                                                                                                                                                                                                                                                                                     |

Covered ecosystems: JavaScript/TypeScript (npm, yarn, pnpm, bun, deno,
framework build caches), Python, Rust, JVM (Gradle, Maven, Kotlin, Android),
Go, C/C++ (CMake, ccache, vcpkg, Conan), .NET, PHP, Ruby, Swift/Xcode, Dart,
Haskell, Scala, Elixir, OCaml, Lean, Julia, R, Zig, and scripting languages.
Package managers are covered too: the Pixi download cache (`~/.cache/rattler`,
or `$RATTLER_CACHE_DIR`) is safe-tier, while its installation (`~/.pixi`, or
`$PIXI_HOME`) and the Homebrew prefix (`$HOMEBREW_PREFIX`, `~/.linuxbrew`,
`/home/linuxbrew/.linuxbrew`, `/opt/homebrew`) sit in moderate behind
`--remove-pixi` / `--remove-homebrew`; Homebrew download caches and build
logs (`$HOMEBREW_CACHE`, `$HOMEBREW_LOGS`) are safe-tier.
Also covered: version managers (nvm, pyenv, rbenv, SDKMAN!, rustup, elan,
ghcup, opam, swiftly, VS Code Server, Claude Code, the Codex daemon and Copilot CLI), Playwright, playwright-go, Puppeteer
and Cypress browsers, HTTP caches of Chrome, Chromium, Edge, Brave, Opera,
Opera GX, Vivaldi, Arc, Yandex Browser, Naver Whale, 360, QQ Browser, Firefox,
LibreWolf, Waterfox, Zen and Floorp, IDE caches (JetBrains, VS Code, Cursor,
Windsurf, Qoder; obsolete extension versions marked in `.obsolete`), the
C/C++ extension database, TabNine models, HuggingFace Hub/Xet caches, Helm
repository caches, file-manager thumbnails, AI agent caches and logs, the
Discord cache, macOS app
updates staged by Sparkle and Squirrel, package manager archives, trash, crash
reports, core dumps and journald logs. Application downloads are covered too:
Chrome bundle clones left by exited browsers (kept while any browser runs the
clone's hard-linked executable, and excluded from reclaimable totals because they may share
their blocks with the installed app), Chromium on-device AI models
(downloaded again when a page uses built-in AI), Google Updater installers, ChatGPT Atlas and Codex app caches,
Electron and electron-builder archives, the Bun transpiler cache, Docker
Desktop and Warp staged updates (kept while the app runs), Zed language
servers, tree-sitter toolchains, Codex plugin staging, the Clang module cache
Crashpad reports (processed ones, and unsent ones after 30 days), rotated app
logs in `~/Library/Logs` (`warp.log.old.2`) and the GitHub CLI run-log cache.
GitHub CLI `run-log-*.zip` archives require `--remove-run-logs` or interactive
confirmation even at the safe tier. Logs may be deleted, expired or inaccessible.
DSS never sends run identifiers to verify remote copies. Archives are aggregated per
home under `~/.cache/gh` (or `$XDG_CACHE_HOME/gh`) and
`%LOCALAPPDATA%/GitHub CLI` on Windows. Only stale archive files are matched;
configuration and authentication files are kept, and a running `gh` blocks
cleanup. Sanitized upload staging in `{TMP}/hive-mind-log-upload-*` and the
older `log-tmp-hive-mind-log-upload-*-sanitized-*` and
`log-home-box-hive-telegram-bot-*` layouts remains moderate-tier. Both rules
check the activity window and open files again before deletion.

The safe tier includes LocalSR caches and idle macOS Metal
and wallpaper caches. The moderate tier includes LocalSR models, the Codex
primary runtime, cached archive-public-sessions and x-ai-router checkouts,
and stale OpenCode temporary workdirs. Git checks protect local changes.
Playwright CLI and MCP output folders qualify for moderate cleanup only
when every entry is a recognized timestamped artifact. Meta Sovereign
cleanup considers only older hash-named runtime releases and keeps the
newest and current releases.

Scan reports label Codex sessions, Hive Mind SQLite stores, OpenCode state,
Package Registry Manager profiles and caches, and GitKraken CLI data as
`app-state`. These entries have no cleanup action. Existing checks for
individual orphaned OpenCode snapshots still apply.

DSS measures formal-ai datasets, isolated agent homes and unknown artifacts
separately. Ordinary cleanup protects them because the directories can mix downloads
with generated data, credentials, history, investigation logs and daemon state.
DSS also keeps Codex thread databases and their SQLite sidecars, Meta Sovereign
snapshots and primary data, Qoder shared indexes and cache, and Zoom CEF's
`component_crx_cache`. A PID or a cache directory name cannot prove recovery.

For one-time selection, start with
`dss clean --force --no-docker --only formal-ai-cache --dry-run --json`.
[Reviewed cleanup](docs/review.md) explains what force can override,
how to preserve individual files, and how to approve a saved plan.
Unverified legacy data can be permanently lost.

Additional Bun install caches under `~/.hive-native`, versioned
`~/.bun/hive-mind-cli-versions/*` and custom roots, plus Corepack's `v1`
store, are report only. Shared links, offline pins and installed dependencies
can retain those files. No native cache command runs for an alternate root.
System scans skip Homebrew cleanup estimates because even read-only brew
probes may populate metadata. The separate Homebrew cache rule remains available.

On macOS, Firefox `startupCache` joins `cache2`. Electron `Partitions/*`
and Package Registry Manager's embedded Chromium profiles qualify only
for `Cache` and `Code Cache` cleanup. A profile needs a regular
`Preferences` file or a `Local Storage` directory. Chromium's matching
Application Support profile also counts. Cookies, databases, offline
storage and service workers stay in place. The report separates these
cache bytes from persistent state.

Home scans check `~/.cache/*/src/Cargo.toml` and `src/target` directly
without walking the rest of `.cache`. The usual Cargo build markers, Git
and activity checks apply. For a deeper checkout use
`dss scan /path/to/checkout --only-root`. Run a fresh scan before
`dss gaps ~/.cache` so the usage report sees the new coverage.

VS Code extensions left behind after the editor is uninstalled are a
moderate-tier leftover that needs `--remove-vscode-extensions`; the check
runs again before deletion and keeps the tree if VS Code reappears.
Installed software is never removed silently. JetBrains IDE builds under
`~/.local/share/JetBrains/Toolbox/apps` (only products holding a
`product-info.json` manifest) need `--remove-jetbrains-toolbox-apps`; the
Steam client library under `~/.local/share/Steam` and its `~/.steam`
launcher links need `--remove-steam-data`, and the client library is
aggressive-tier because games, Proton prefixes and saves that are not
synced to the Steam Cloud are lost; global pip packages under
`~/.local/lib/python*/site-packages` need `--remove-python-packages`;
VS Code settings and workspace state in `~/.config/Code/User` left behind
by an uninstalled editor need `--remove-vscode-user-data`, rechecked
before deletion. Every interactive confirmation shows the item's reason —
what removal deletes and which official uninstall path preserves it —
before asking. Rust toolchains installed by the rustup snap under
`~/snap/rustup` are pruned like native rustup toolchains: the default,
project-pinned and newest stay, older releases are moderate. Removing a Pixi
or Homebrew installation needs `--remove-pixi` or `--remove-homebrew`, is
held while `pixi` or `brew` runs, and a root-owned prefix is reported up
front instead of failing mid-clean; the reason text points at the official
uninstall script first. With `--clean-shell-config`, the pixi/brew PATH and
shellenv lines are also deleted from `~/.bashrc`, `~/.profile`,
`~/.bash_profile`, `~/.zshrc` and `~/.config/fish/config.fish` — a dry run
previews the exact lines, every file is backed up before it is rewritten,
and the audit lists the backups with a reminder to start a new shell
session so PATH changes take effect.
Telegram pure caches, Safari/WebKit,
Chromium code/GPU/Dawn/service-worker caches and marker-validated Electron
caches are included. Old Playwright browser revisions are kept while a
Playwright package recorded in the registry's `.links` still launches them or
a browser runs from them; Playwright installs and downloads left in temporary
directories are removed once untouched. Telegram caches are removed only
while Telegram is not running. Telegram databases, browser profiles and
Playwright MCP profiles are preserved. macOS access failures explain when Full Disk Access
is needed. Agent scratch cleanup requires inactivity and Git safety checks.
Anything inside a Claude Code session scratchpad
(`{TMP}/claude-<uid>/<project>/<session>`) is kept until the session and its
transcript in `~/.claude/projects` stay untouched for the inactive window
(30 days), checked again right before deletion.

## Safety

- **Dry run by default.** `scan` never deletes. `clean` and `emergency`
  delete only with `--yes` or an interactive yes, and never with
  `--dry-run`.
- **Regenerable data only.** Every rule describes data that a tool
  recreates: a cache, a build output or a dependency install.
- **Liveness checks, repeated right before each path is deleted.** Paths
  that a process holds open (`/proc/*/fd`, `cwd`, `exe`, or `lsof` on
  macOS) are skipped. So are projects with a running `cargo`, `gradle`,
  `npm`, `node` or similar tool, and anything modified within
  `--older-than` (1h). How long ago a project was last used does not
  matter. A tool running elsewhere does not block a runtime cache it is not
  using: a script of an installed project keeps no lock on the Bun install
  cache, while `bun install`, `bunx` or an auto-installing script does.
  A directory on the `PATH` of a running process is kept too: the process
  may still start programs from it.
- **Per-app macOS folders stay while their app runs.** Caches, containers
  and other folders under `~/Library/<kind>/<bundle-id>` belong to the app
  with that bundle identifier, read from the `Info.plist` of every bundle a
  running process starts from. Such a folder is blocked while that app, a
  helper or an updater of it runs (for example the WebKit cache of Music,
  Telegram's group container), even when no rule names the app's process.
  A path held open names its holder: `in use: <path> (pid N, App)`.
- **Blocked space is grouped by what frees it.** A `WARNING:` line and the
  `FREEABLE ON CONDITIONS` section total blocked space by the condition that
  clears every blocker of an item: quit an app, a process or Claude Code
  session ending, files closing, the activity window passing, a container
  stopping or a later scan finishing what this one ran out of time for.
  Items kept for Git state, protected installs or unverifiable records are
  counted apart. `clean` repeats the summary after the plan. Rerun dss once
  a condition is met; it rechecks everything before deleting. `clean` scans
  again instead of reusing a saved scan when a process named by its blockers
  has exited, and warns when the scan behind its plan stopped early (for
  example at `--scan-budget`), since items it never reached are not planned.
- **Toolchain versions are kept while anything may need them.** The
  manager's default and aliases, versions pinned by a project (`.nvmrc`,
  `rust-toolchain.toml`, ...) and the newest install stay. A partial nvm pin
  such as `20` keeps only the newest matching 20.x, as nvm resolves it. A
  version holding globally installed npm packages or pyenv virtual
  environments is blocked; bundled `npm`/`corepack` and use-m caches
  (`<name>-v-<version>`) are reinstalled on demand and do not count.
  A Claude Code version stays while a running session uses it: its
  executable is open, or its `~/.local/state/claude/locks/<version>.lock`
  names a live process or cannot be read. All of this is checked again right
  before each version is deleted. Container paths are checked individually before each bounded deletion batch.
- **Rust builds are pruned in two parts.** `cargo-superseded` removes
  older hashes of a unit (`.rlib`, `.rmeta`, `.so`/`.dylib`/`.a`,
  `build/*`, `.fingerprint`) that a newer build replaced, but never while
  `cargo` or `rustc` runs in the project: a running build may have judged
  them fresh. `cargo-superseded-leaf` removes incremental session
  directories idle for 3 hours and test/example binaries older than 3
  hours that a newer build replaced. Nothing links against them, so this
  part stays eligible while cargo runs; each file a process runs or holds
  open is skipped.
- **Running tasks must survive.** Before its first deletion in an
  environment (the host or a container), `clean` records PID 1, agents
  (`claude`, `codex`, `solve`, ...) and build tools (`cargo`, `gradle`,
  ...) with their start times. It checks them again after every removed
  path and item. If one is gone or its PID was reused, cleaning in that
  environment stops at once, and the audit log and summary say which
  process was lost. A build that simply finishes during the cleanup also
  stops it: an exit cannot be told apart from a crash.
  Host cleanup watches processes in its own mount namespace; each container
  watches its own tasks. Processes with unknown namespace membership remain
  watched.
- **Git awareness.** Whole projects and containers are protected while they
  have unsaved changes, unpushed commits or stashes. Ignored dependency and
  build outputs can be cleaned despite unrelated source changes; tracked or
  non-ignored files inside an artifact remain protected. Stopped-container scans show
  Git state before cleanup. Unstaged and untracked files can be recognized
  as preserved when their bytes and modes all match one cached remote ref,
  such as `origin/recovery/<branch>`. No remote fetch is performed; missing
  refs, staged work and unreadable files remain blockers. Detached upstream
  checkouts are accepted only when their commit is reachable from a remote
  ref. Nested Docker layer copies and temporary Codex plugin checkouts are
  excluded from this inspection. Unsaved container work requires an exact
  `--allow-dirty-container ID` override.
- **Audit log on every run.** Each run, dry runs included, writes
  `dss-<command>-<time>-<pid>.json` with every decision, the bytes freed
  and left per environment, and disk usage before and after. Scan audits
  include every candidate and its blockers; blocked candidates do not
  contribute to reclaimable tier totals.
  If a read-only scan cannot save its audit, it warns and still prints the
  report. When the disk is full, `clean` and `emergency` delete anyway and
  write their audit as soon as deletions free room; if it never fits, the
  summary says `Audit log: not written (ENOSPC ...)`. Other audit failures,
  such as an unusable `--audit-dir`, still stop them before deleting. Root scans with another user's `HOME` use a private temporary audit
  directory. Set `--audit-dir` to choose a persistent writable location.

- **apt repair is read-only until asked for.** `dss registries` diagnoses
  missing, disabled or orphaned apt sources and the packages that depend on
  them without changing anything. `--repair` previews the plan: official
  Ubuntu sources are regenerated for the detected release and architecture,
  third-party lists are restored only from verified vendor definitions or an
  explicit `--restore-from` backup (never arbitrary content), and
  `--remove-orphans` plans removal of orphan repos and their keyrings.
  `--yes` applies the plan, and only as root: every overwritten or removed
  file is copied into a timestamped backup directory first, the run is
  recorded in the audit log, and `apt-get update` verifies the result. Keys
  are never fabricated — a vendor whose `signed-by` keyring is missing is
  skipped with a note. Repair has no configuration flag: it runs only when
  the command and flags say so.

Long-lived `npm exec`/`npx` servers allow idle npm download and node-gyp
header caches to be cleaned. Active npx hashes remain protected through
their child command paths, working directories and open files; other
hashes are separate candidates subject to the age window. Install commands
still block relevant caches. Bunx, pnpm dlx and Yarn dlx entries use the same
path protection, and dss always protects its own installation. Interrupts
finish the partial audit and report the abort. Unreadable processes retain
their readable identity; uncertain activity blocks relevant paths and owners
and produces one environment hint. Old isolation logs and sanitized upload staging
are moderate-tier candidates. Opam download cleanup removes its cache
directory directly and does not invoke `opam clean` or migrate the root.

Scans have a ten-minute budget per filesystem environment (two minutes for
`dss emergency`, which must act quickly on a full disk), configurable with
`--scan-budget 30m` (library: `scanBudget`). Progress goes to stderr, leaving
JSON stdout clean. SIGINT and SIGTERM stop new work, cancel subprocesses and
print completed findings marked `aborted`; incomplete findings remain blocked.
The CLI exits 130 or 143 respectively. A second signal exits immediately.
Library callers can pass an `AbortSignal` and an `onScanProgress` callback.

Global caches run first, retaining their usual sizing priority, and emit findings as each rule finishes. Non-interactive
`clean` plans or deletes completed safe host caches while the remaining discovery
continues. `emergency` does the same, checks actual free space after each deletion,
and skips the remaining scan once the goal is met. Interactive runs show a plan
before asking for deletion consent. A later phase hitting its budget blocks its
partial findings while completed independent findings stay usable.

Project discovery uses eight directory workers, prunes matched generated trees,
Git objects, home media/Photos libraries, macOS Library and mounted volumes.
Source activity is checked separately without sizing entire project trees again.
Spotlight (`mdfind`) or `plocate`/`locate` supplies verified early hints when
available; the walk also runs because an index can miss files. Version-pin discovery
also prunes dependency/build trees.

The persistent `index/` stores directory listings and candidate measurements.
Each descendant directory's own mtime/ctime and identity is checked before reusing
its listing, so a nested addition is visible even when an ancestor did not change.
Unchanged directories avoid another listing; discovery still checks their metadata.
Sizing uses bounded workers and `du -skx` when no recursive activity timestamp is
needed. With the activity window disabled, sizes cached for up to an hour are labeled **estimated**, because changing
an existing descendant need not update the candidate's directory mtime. Cleanup
always bypasses that cache and rechecks processes, open files, Git, path boundaries
and sizes. Safe cleanup also rechecks source activity. Explicit moderate cleanup
preserves the ability to remove ignored dependencies when only source changed.
Library callers opt into state with `cacheDir`.

On macOS, reports include `sysctl vm.swapusage` and the largest memory consumers
from `top` (memory includes compressed and swapped pages). These are memory
diagnostics, not verified per-process swap ownership. On Linux, reports include
`/proc/meminfo` swap and the processes with the most swapped memory (`VmSwap`).
Each scan records swap usage and its largest holders in the state directory, so
the next scan shows how much both grew during the last week. A `WARNING:` line
appears when swap grew by 1 GiB or more, is at least 75% full, or exceeds the free
disk space it can grow into, naming the processes holding the memory and their
growth. The dss run itself is listed as `(this dss run)` and never named as a
process to quit. Long-running AI agent sessions keep their history in memory: quitting and
resuming them (`codex resume <session-id>`, `claude --resume`) releases it. When
Docker Desktop consumes memory, saving work and restarting it or lowering its VM
memory limit can help. dss never deletes swap files.

Git clones in temporary directories (`{TMP}/*` and `{TMP}/*/*`) are safe to remove
once untouched for the activity window when every worktree sharing the repository
is clean, none lives outside the clone, nothing is stashed, and every commit
reachable from `HEAD`, a branch or a worktree is advertised by an https or ssh
remote. That last check runs `git ls-remote` against the remote rather than
trusting remote-tracking refs, outside any repository, with only the https and
ssh transports and no prompts. Clones of local paths and clones whose `.git` is a
symlink are left alone, and cleanup repeats every check right before deleting.

Cache discovery honors tool configuration before default paths, including
`GOMODCACHE`, `GOPATH`, `GOCACHE`, `CARGO_HOME`, `RUSTUP_HOME`,
`GRADLE_USER_HOME`, `DENO_DIR`, `BUN_INSTALL_CACHE_DIR` and `XDG_CACHE_HOME`.
Go, npm, pip, Yarn and pnpm cache queries are bounded and cached per environment.
Safe rules also cover perlbrew build/download trees, SDKMAN tmp/archive contents,
nvm downloads, idle `target/semver-checks`, and downloaded Ruby `.gem` files.
SDKMAN parent directories and installed gems are preserved.

## Docker

With `--docker`, or automatically when a daemon is reachable, `dss` handles
three kinds of Docker data:

- **Daemon data:** `docker system df`, dangling images and build cache.
  `--include-volumes` lists unattached volumes for manual inspection; it
  does not delete them.
- **Unused tagged images** are listed with their size, creation date and
  the container that used them last (from the `docker inspect` backups
  of containers dss removed), when known. No tier removes them, emergency
  mode included: approve each one with `--remove-image REF` (`repo:tag`,
  `repo` for `:latest`, or an id prefix of at least 12 characters) or an
  interactive yes for that image. The summary line counts them, and
  stopped containers that need consent, as `needs explicit consent`, so
  the tier totals match what `clean --tier … --yes` removes.
- **Running containers** are never stopped, restarted or removed. They are
  scanned and cleaned from the inside through `docker exec`, with the same
  rules and liveness checks as the host. Outside Desktop, an unreadable `/proc` probe is
  retried with a read-only root `docker exec --privileged` inspection. If
  this is denied or incomplete, cleanup stays blocked and names the
  unreadable processes. This also applies when dss runs inside a container
  with access to its Docker daemon.
  Root probes also retry unreadable processes as their owning UID/GID with
  `setpriv` when available. Readable evidence is retained after failed retries;
  unresolved inspection produces one environment hint. Blocked totals show
  measured bytes and separately identify visible bytes whose freeable size is
  unknown.
- **Stopped containers** are listed with their size, image, command, owner
  session (`HIVE_MIND_PARENT_SESSION_ID` and other session labels or
  environment variables, else a session id in the container name), task
  URL, exit code and reason, OOM flag and end time, and the Git state of
  repositories in their writable layer. The layer is copied out with
  `docker cp` and checked with Git. A container is removed only with
  `--remove-stopped-containers` or after an interactive yes per container,
  and only when its Git state is clean. Before `docker rm`, its logs and
  `docker inspect` output are saved to `--backup-dir`.
- **Containers kept for investigation** (a non-zero exit code or OOM
  killed) are never removed by a tier or by `--remove-stopped-containers`,
  in emergency mode too. Name each one with `--remove-container ID|NAME`
  (a full name, or an id prefix of at least 12 characters) to remove it.
  Alternatively, `--investigation-max-age 7d` lifts holds for containers
  that ended at least seven days ago; removal still requires consent and
  Git checks. The default keeps investigation holds indefinitely.

Each running container has a separate `daemonProbe` outcome for nested
Docker. Shared daemons name the matched environment. An absent socket or
missing CLI ends that branch. A missing CLI or depth cutoff marks coverage partial. Failed probes and skipped running
targets appear in coverage errors. DSS leaves those containers untouched.

On Docker Desktop run `dss docker scan --recursive --depth 5 --safe-only --fresh --json > report.json`,
then `dss clean --from report.json --tier safe --dry-run`. Review each level
before replacing `--dry-run` with `--yes`. Raise the depth for deeper branches.
Desktop uses ordinary exec without privileged retries. The top container
exposes VM MemAvailable and its cgroup v2 memory.max and memory.current.
Nested daemons use their own environment. Each needs 512 MiB headroom,
readable mountinfo and a successful Docker diff (8 MiB, 100,000 entries
and a 100,000-file candidate budget). Only an added root qualifies. Mixed
trees, mounts and nested daemon storage are protected. For mixed trees,
`writableDescendants` lists individually added single-link files and
`provenBytes` reports their subtotal outside reclaimable totals.
DSS measures allocated
blocks before and after removal, which does not imply that the VM disk
image immediately shrinks. Unverifiable paths have `sizeUnknown`, a
`layerReason` and a blocker. A measured zero is distinct from unavailable attribution. When
only attribution is missing, `--min-size` uses the measured merged size
(`totalBytes`). Candidates with no reliable bound (`totalSizeUnknown`)
remain visible for inspection.

Container cache sizes count changed writable-layer file blocks and mounted
data. Immutable image data is reported separately as `imageBytes` and is
excluded from reclaimable totals, including the host scan when dss runs
inside an identifiable container. Image-only caches stay visible and blocked;
rebuild the image to remove that data. These estimates exclude directory
metadata overhead. A small stopped container pinning a large image is shown
even below `--min-size`; its potential image bytes require a separate image
removal after the container is removed.

`--no-docker` makes no Docker calls, including for storage accounting and
saved-report cleanup. An overlay root without authoritative upperdir evidence
has unknown freeable bytes and contributes zero to reclaimable totals.
Measurements prefer accessible upperdirs; the diff fallback shares one
serialized snapshot and cached stats per container/run, checks host and cgroup
memory headroom, and skips excessive candidate counts. Fresh Git checks before
stopped-container removal still inspect new work. Verbose mode reports storage
measurement progress. Host scans prune runtime, nested overlay, read-only and
unselected mount points; explicitly selected ordinary mount roots are allowed.
For containerd-backed running containers, the daemon-side init process's
`/proc/<pid>/mountinfo` supplies the overlay upperdir when `GraphDriver` is absent.
JSON environments and the text summary show the storage source. Paths are
measured on the daemon host and removed inside the container so overlay
whiteouts are respected; cleanup reports the measured change in allocated
upperdir blocks when available. Remote filesystem operations use bounded
POSIX-shell batches and do not require Node inside the target container.

Docker discovery uses a size-free container listing and measures each
container independently. Failed size queries are retried once; objects
remain visible with `sizeUnknown` when measurement fails. Scans continue
through other objects and nested daemons, report partial errors, and return
a nonzero CLI exit status when discovery is incomplete.

`--recursive` follows Docker-in-Docker: a container that runs its own daemon
is scanned as a new environment, down to `--depth` levels (default 3). The
CI job `Docker-in-Docker Integration` builds a host → l1 → l2 chain and runs
`tests/integration/dind.mjs` against it (`bun run test:dind`).

### Mounted drives

```sh
dss scan --all-drives                    # fresh reclaimable totals by tier and drive
dss usage --all-drives --jobs 1          # one usage tree per drive, walked serially
```

By default both reports list mounted local drives with their total, used
and available bytes and show which drives the search missed. Use
`--all-drives` in place of positional paths to include every local disk,
including SSDs. For example, a disk at `/home/konard/Archive` gets its own
search and its bytes are counted separately from `/`. The flag is limited to
`scan` and `usage`. It leaves Docker discovery and cleanup defaults unchanged.

`scan` searches writable drives within the usual depth, exclusion and time
limits. The `drives` array includes each mount's `status`, `disk` capacity and
cumulative `totals`. The combined scan totals can also include Docker and
actions spanning drives. `usage` needs `du` on Linux or macOS and uses the
latest saved scan or clean for its `known` estimates. Run the scan first
for current estimates. Volumes can share underlying storage, so avoid
adding their capacities together. Both library calls accept
`{ allDrives: true }`.

### Scan roots

By default `dss scan PATH` also checks fixed host locations and Docker.
Their items, sizes and file counts appear alongside the project results.
Use `dss scan PATH [PATH...] --only-root` for project rules alone (equivalent
to `--scanner projects --no-docker`). Disk capacity still describes the volume.
To preview exactly that scope, save the JSON report and pass it to clean.

```sh
dss scan ./project --only-root --fresh --json > scan.json
dss clean --from scan.json --tier safe --dry-run
```

Project discovery walks a list of roots per environment; the traversal
policy (which mount points are crossed) uses the same requested roots, so
both always agree:

- host: the positional `paths` (`roots` in the API), otherwise the homes and
  temporary directories;
- every scanned container, at every Docker depth: `--container-root PATH`
  (`containerRoots`, repeatable) replaces the defaults; without it, the
  container's homes, temporary directories, existing common workspace paths
  (`/workspace`, `/workspaces`, `/app`, `/src`, `/code`, `/project`,
  `/usr/src/app`) and every host root that also exists inside the container.
  Host and container paths are different namespaces, so no path is remapped.

Each JSON environment carries `scope`: its roots with `source` (`roots`,
`container-roots`, `home`, `tmp`, `container-default`) and `status`
(`searched`, `partial`, `absent`, `inaccessible`, `pruned`, `excluded`,
`not-searched`), plus `maxDepth`, `exclude` and `prunedMounts`. The text
report names each requested root and its status. `scanStatus: complete`
means complete within that scope; exclusions, mount boundaries and liveness
checks still apply.

### Project caches and generated outputs

- Chromium and Electron profiles need a `Preferences` file or `Local Storage`
  directory. Only cache leaves such as `Cache`, `Code Cache`, `GPUCache` and
  `Service Worker/CacheStorage` qualify. Root caches such as
  `component_crx_cache` and `GraphiteDawnCache` also accept `Local State`
  or a marked `Default` profile.
- A directory named `cache` can contain pairs of `<64 hex digits>.lino` and
  `.lino.sha256` files, with optional matching `.links` files. Unpaired or
  unrelated files disqualify the directory.
- `out`, `dist` and `build` require a packaging script in `package.json` and
  Electron app bundles with `Contents/Resources/app.asar`. Web builds can
  also qualify with a matching Vite or Astro (`dist`) or Create React App
  (`build`) command, HTML entry point and generated asset layout.
  `.deploy`, traces, test evidence and data directories do not qualify by name.

Git and activity checks still apply. Run `dss scan PATH --only-root --fresh`
before `dss gaps PATH` or `dss usage PATH`. Both use the latest saved scan
to distinguish covered leaves from unknown siblings. Increase `--max-depth`
on the scan for leaves deeper than six levels.

For a comprehensive comparison run `dss scan PATH --no-docker --fresh --json > scan.json`
and `dss gaps PATH --baseline scan.json`. A saved clean audit also works.
The report includes baseline age, filters, scope and errors. Missing evidence
from narrow, incomplete, older-format or absent scans appears in `unverified`.
Only observed gaps contribute to totals and `--create-issue`. Current and
protected versions can be recognized even without a cleanup candidate.

### Temporary workspaces

Run `dss scan --temp-projects --safe-only --fresh --json > temp.json` and
`dss clean --from temp.json --tier safe --dry-run`. Use
`dss docker scan --recursive --temp-projects` for running containers only.
The preset runs project rules to depth 12 (override with `--max-depth`)
under the environment's temporary directories. On macOS the system alias
`/tmp` resolves to `/private/tmp`. Explicit roots replace preset defaults,
and exclusions and mount boundaries still apply. Review the reported roots
and access failures. Only recognized outputs are candidates. The preset
doesn't remove the workspace, its source, logs or reports.

On the host, `--temp-projects` also reports occupied space and discovery
depth for temporary Git checkouts and extracted Node distributions. Use
`--only temp-git-clones` to inspect just the checkouts. Discovery stops at
the checkout and does not authorize removal. The ordinary shallow clone
rule still requires remote verification. Global scans also inventory
`temp-node-runtimes` and `cached-tool-sources` under tool cache roots.
Inspect the blockers for ignored files, local refs, worktrees, global
commands, external links and active consumers.

### Preview safeguards

DSS keeps Docker Desktop delta patches and staged application bundles for
possible installation or rollback. For Python `__pycache__`, the plan
lists individual bytecode files with regular source files beside the cache.
The directory, links and unverified files stay in place. Review
`skippedPaths` and `skippedSelections` in JSON for exceptions.

During `clean --from REPORT --dry-run --json`, stderr reports checked
items, total items and elapsed time every five seconds. stdout remains a
single JSON document. Preview checks share process and open-handle snapshots
for up to two seconds per environment. Apply refreshes them before removal.
See the [safety analysis and test map](docs/case-studies/issue-148/README.md).

### Scan coverage and age limits

`--safe-only` skips higher-tier global rules and filters the final result
to safe-tier items. For large rules DSS rotates batches of 32 paths and
reports the active rule and remaining work. A time limit still applies to
each environment. Both scan and cleanup reports include `coverage`, with
error counts, affected rules, distinct skipped private directories, non-root
scope and retry guidance. A completed scanner loop can have partial coverage.
Drive reports distinguish fixed global matches from project traversal and
omit auxiliary macOS volumes from wider-search recommendations.

The default one-hour window and `--older-than 1h` both check descendant modification times during
scanning and revalidation, including when using a saved plan. A fresh
descendant keeps its cache. Commands that cannot enforce the window are
held or replaced with checks on the individual paths. This includes holding unfiltered image and stopped-container removal. Use `--older-than 0` to disable this window. Other safeguards still apply.

The macOS report distinguishes VS Code agent SDK versions by provider,
Notion pending updates, tree-sitter language-pack bundles and runtime files,
and Music artwork. These are report-only. Older SDKs can still be pinned,
pending ZIP files can be needed by an updater, and parsers may be needed
offline. Music subscriptions and library data stay outside the artwork rule.
Safe-only scans record the paths under `scope.recognized`.

### Reading blocked and shared space

`totals.blocked.other` is part of `totals.blocked`. Each ID in its `itemIds`
points to an entry in `items` with the path and all blockers. At least one
blocker needs more than waiting for activity to stop. For example, consent
to remove Homebrew cannot override ownership of `/opt`. Review the install
with its owner and rescan with appropriate permissions. For a PATH blocker,
close the process that uses the install and rescan. `totals.consent` counts
unblocked items that still need explicit approval.

`shared` includes APFS clones with `sharingUncertain: true`. Their
`apparentBytes` may count the same blocks repeatedly. They add zero bytes
to reclaimable totals because exclusive allocation is unknown.

### Hard links

Sizes are physical reclaimable bytes. A file's blocks count toward an item
only when every hard link to it lies inside the deletion set: a package
cache or `node_modules` hard-linked to a shared store (pnpm, Nix, uv) reports
those blocks as `sharedBytes`, next to `allocatedBytes` (what `du` prints).
Each `dev:inode` is counted once across the whole selection, so files linked
between two selected paths are reclaimable once. In the audit log,
`sharedBytes` lists blocks that stayed allocated; `freedBytes` is a measured
before/after value for Docker writable layers (counting only blocks whose
every hard link is inside the deletion set, marked
`freedAccounting: 'hardlink-aware-measurement'`) and otherwise the link-aware
estimate, marked with `freedEstimated` and `freedAccounting`.

## Emergency mode

`dss emergency --free 20G` (at least 20 GiB available) or
`dss emergency --until 80%` (at most 80% used) works through the tiers in
order. Within a tier it removes caches first, then Docker objects, and
stopped containers last, only when approved. It re-reads the disk after
every deletion and stops as soon as the goal is met. It exits with 3 when
even the aggressive tier cannot reach the goal. `--path` chooses the volume
(default `/`); items on other host volumes are skipped.

## Library

```js
import { scan, clean, emergency, formatReport } from 'disk-space-saviour';

const report = await scan({ roots: ['/work'], docker: false });
console.log(formatReport(report));

// Library calls delete unless dryRun is set.
const audit = await clean(report, { tier: 'safe', dryRun: true });
console.log(audit.plannedBytes, audit.file);

await emergency({ free: '20G', removeStoppedContainers: false });
```

Types ship in `src/index.d.ts`. See `examples/basic-usage.js` for a runnable
example and `examples/universal-app` for a report viewer.

## Configuration

| Option / variable                | Default                                    | Purpose                                     |
| -------------------------------- | ------------------------------------------ | ------------------------------------------- |
| `--audit-dir`, `DSS_AUDIT_DIR`   | `$XDG_STATE_HOME/disk-space-saviour/audit` | Where audit logs go                         |
| `--backup-dir`, `DSS_BACKUP_DIR` | `…/disk-space-saviour/backups`             | Container log backups before `docker rm`    |
| `--older-than`                   | `1h`                                       | Activity window; newer files are kept       |
| `--inactive`                     | `30d`                                      | Idle time before agent scratch is abandoned |
| `--min-size`                     | `1M`                                       | Smaller items are not reported              |
| `--depth`                        | `3`                                        | Docker nesting depth                        |
| `--journal-keep`                 | `512M`                                     | journald size to keep                       |
| `--jobs`, `--workers`            | physical core count                        | Background worker pool size; `1` is serial  |
| `--verbose`, `DSS_DEBUG=1`       | off                                        | List everything, trace commands and timings |

`$XDG_STATE_HOME` falls back to `~/.local/state`. Linux and macOS are
supported (liveness uses `/proc` on Linux and `lsof` on macOS).

Scan and measure phases run through a bounded worker pool sized to the
physical core count (hyper-threaded siblings count once: 4 physical cores
on an 8-thread i7-6700K give 4 workers, not 8). `--jobs N` overrides the
pool and `--jobs 1` forces serial work; the effective size appears in the
report's TIMINGS section and `jobs` field.

### Repository settings

#### Protected-Branch Release Pull Requests

If `main` requires pull requests and the `Pipeline Status` check, configure a
repository secret named `RELEASE_PR_TOKEN`. It must be a fine-grained PAT for
an automation actor other than the workflow's built-in `GITHUB_TOKEN`, scoped
to this repository with Contents and Pull requests write access and Checks read
access. The release and generated-preview fallbacks use it to open the PR, wait
for the PR's own checks, and merge only after they pass. The manual
changeset-PR mode uses it for the same reason. Teams that generate short-lived
GitHub App installation tokens can wire that action output to the same workflow
inputs instead of storing a PAT.

Repositories that allow the release workflow to push directly to `main` do not
exercise the fallback, but manual changeset PR creation still requires this
secret.

#### Optional Docker Hub Publishing

Docker publishing is disabled by default. To enable it for a project that ships
a Docker image, add a `Dockerfile` and configure these GitHub Actions settings:

| Setting              | Type               | Description                                                                           |
| -------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `DOCKERHUB_IMAGE`    | Variable           | Docker Hub image name, for example `namespace/image`. This enables Docker publishing. |
| `DOCKERHUB_USERNAME` | Variable           | Docker Hub username used by `docker/login-action`.                                    |
| `DOCKERHUB_TOKEN`    | Secret             | Docker Hub access token used for registry authentication.                             |
| `DOCKER_CONTEXT`     | Variable, optional | Docker build context. Defaults to `.`.                                                |
| `DOCKERFILE`         | Variable, optional | Dockerfile path. Defaults to `./Dockerfile`.                                          |

When enabled, the release workflow waits until the exact published npm version
is visible in the npm registry, then publishes Docker Hub tags for `latest` and
that same version. The Docker build also receives `NPM_PACKAGE_VERSION` as a
build argument so Dockerfiles can install the matching published package.

#### ESLint Rules

Customize ESLint in `eslint.config.js`. Current configuration:

- ES Modules support
- Prettier integration
- No console restrictions (common in CLI tools)
- Strict equality enforcement
- Async/await best practices
- **Strict unused variables rule**: No exceptions - all unused variables, arguments, and caught errors must be removed (no `_` prefix exceptions)

#### Prettier Options

Configured in `.prettierrc`:

- Single quotes
- Semicolons
- 2-space indentation
- 80-character line width
- ES5 trailing commas
- LF line endings

## Development

```bash
bun install --frozen-lockfile
bun run test              # Bun test suite (CI runtime), 30s per test
npm run test:node         # optional Node.js fallback (not run in CI)
deno test -A --parallel   # optional Deno check (fixtures need -A; not run in CI)
bun run check             # lint + format + duplication
bun run test:dind         # Docker-in-Docker integration (needs --privileged)
bun bin/dss.js scan --verbose
```

### Project Structure

```
.
├── .changeset/           # Changeset configuration
├── .github/workflows/    # GitHub Actions CI/CD
├── .husky/               # Git hooks (pre-commit)
├── examples/             # Usage examples
│   └── universal-app/    # React + GitHub Pages + Electron + Capacitor app
├── scripts/              # Build and release scripts
├── src/                  # Source code
│   ├── index.js          # Main entry point
│   └── index.d.ts        # TypeScript definitions
├── tests/                # Test files
├── .eslintrc.js          # ESLint configuration
├── .prettierrc           # Prettier configuration
├── bunfig.toml           # Bun configuration
├── deno.json             # Deno configuration
└── package.json          # Node.js package manifest
```

### Multi-Runtime Support

This template is designed to work seamlessly with all major JavaScript runtimes:

- **Bun**: Primary runtime and the only test runtime in CI, with the highest performance and native test support (`bun test`)
- **Node.js**: Optional local fallback compatibility runtime, uses the built-in test runner (`node --test`)
- **Deno**: Optional local compatibility runtime with built-in TypeScript support (`deno test`)

The [test-anywhere](https://github.com/link-foundation/test-anywhere) framework provides a unified testing API that works identically across all runtimes, so the same test files run under Bun in CI and under Node.js or Deno locally.

### Package managers and locks

Bun is the default and uses the committed `bun.lock`. The committed
`package-lock.json` supports reproducible Node.js fallback installs with `npm ci`
and npm advisory auditing. Deno uses `deno.json` and `deno.lock` for local
compatibility runs. CI runs the Bun test suite only; CI enforces the lockfile
policy for both the root and example; see
[lockfile maintenance](docs/bun-and-space-accounting.md#lockfiles-and-runtime-exceptions).

### Universal App Example

The template includes `examples/universal-app`, a Vite React app that imports
`add` and `multiply` from `src/index.js` and renders a visual calculator UI.
The same static build is used by:

- GitHub Pages (`bun run example:web:build`)
- Electron desktop packaging (`bun run example:desktop:package`)
- Capacitor Android/iOS sync (`bun run example:mobile:sync`)

The example app has its own `package.json` and lockfile so template users can
opt into the frontend stack without adding React, Electron, or Capacitor to the
library package itself.

See [examples/universal-app/README.md](examples/universal-app/README.md) for
local web, desktop, Android, and iOS testing instructions.

### Code Quality

- **ESLint**: Configured with recommended rules + Prettier integration
- **Prettier**: Consistent code formatting
- **Husky + lint-staged**: Pre-commit hooks ensure code quality
- **File size limit**: Files must stay under 1500 lines for maintainability (enforced via ESLint and CI)

### Release Workflow

The release workflow uses [Changesets](https://github.com/changesets/changesets) for version management:

1. **Creating a changeset**: Run `bun run changeset` to document changes
2. **PR validation**: CI checks for valid changeset in each PR
3. **Automated versioning**: Merging to `main` triggers version bump
4. **npm publishing**: Automated via OIDC trusted publishing (no tokens needed)
5. **Optional Docker Hub publishing**: When configured, waits for the exact npm version and tags the Docker image with that version
6. **GitHub releases**: Auto-created with formatted release notes

> **First release of a brand-new package**: npm publishes only through
> trusted publishing, and a trusted publisher can only be attached to a package
> that already exists (the first publish from CI fails with `E404`). Publish the
> first version once with
> [package-registry-manager](https://github.com/link-foundation/package-registry-manager):
> `bunx --bun package-registry-manager setup --registry npm --execute`. It signs in
> through the browser, publishes, attaches this workflow as the trusted
> publisher and signs out again. No npm token is ever stored.

#### Manual Releases

Choose a mode in the **Checks and release** workflow.

- **checks** validates the full selected revision without publishing. Choose the intended branch when dispatching.
- **instant** bumps the version and publishes immediately.
- **changeset-pr** opens a PR with a changeset for review.

### CI/CD Pipeline

The release workflow compares the synthetic PR merge with its first parent or the
complete push range on main. When the comparison is unavailable it checks the
whole tree. Relevant fast checks run before the Bun test matrix.

1. Check JavaScript syntax across tracked sources, scripts and examples.
2. Run ESLint, Prettier, jscpd and secretlint, including compressed evidence.
3. Enforce the 1,500-line limit and validate required documentation.
4. Reject manual version changes and require one new changeset for code PRs.
5. Test with Bun on Linux, Windows and macOS. Two shards cover the macOS suite.
   Docker build and Docker-in-Docker jobs exercise container behavior.

Separate workflows check Markdown and HTML links, audit both dependency trees,
inspect CodeQL results, lint workflows and shell scripts, and build the example.
Each workflow reports failures, unexpected skips and unexplained cancellations.
If GitHub never assigned a hosted runner, a default-branch workflow can request
up to two retries. The first automatic retry uses the alternate macOS pool.
See [CI timeout budgets](docs/CI-TIMEOUT-BUDGETS.md) for the safeguards.

On main, the release job combines pending changesets and publishes the validated
package with its version metadata. It checks the npm tarball size before upload
and smoke-tests the published package. Optional Docker publishing builds native
images and verifies both platforms in the published tags.

#### Reasonable Timeouts

Every CI job declares an explicit `timeout-minutes` so hung steps fail
in minutes instead of reaching the GitHub Actions default of six hours.
Fast checks use 5-10 minute caps, release jobs use 50 minutes, and the
link checker uses 10 minutes for external network variance.

That cap is a backstop, never the deadline: GitHub reports a job it
kills as **cancelled**, not **failed**. Long steps therefore own an
explicit budget via `scripts/run-with-budget-warning.sh`, which warns at
70% of the budget and fails the step with exit code 124 when it expires.
See [CI-TIMEOUT-BUDGETS.md](docs/CI-TIMEOUT-BUDGETS.md).

Individual tests are also capped inside the runner: `bun run test` runs
`bun test --timeout 30000`, and the CI Bun runner uses the same command.
This bounds a _single test_, not the suite, which is why the suite budget
above exists. The optional Node.js and Deno fallbacks are not run in CI;
when used locally, Node bounds a single test with
`node --test --test-timeout=30000` and Deno relies on its step budget.

See [BEST-PRACTICES.md](docs/BEST-PRACTICES.md) for detailed explanations of each practice.

#### Robust Changeset Handling

The CI/CD pipeline is designed to handle concurrent PRs gracefully:

- **PR Validation**: Only validates changesets **added by the current PR**, not pre-existing ones from other merged PRs. This prevents false failures when multiple PRs merge before a release cycle completes.

- **Release-time Merging**: If multiple changesets exist when releasing, they are automatically merged into a single changeset with:
  - The highest version bump type (major > minor > patch)
  - All descriptions preserved in chronological order

This design decouples PR validation from the need to pull changes from the default branch, reducing conflicts and ensuring that even if CI/CD fails, all unpublished changesets will still get published when the error is resolved.

### Deploying the example app

The `example-app.yml` workflow deploys the universal example app to GitHub
Pages on matching pushes to `main`. In **Settings → Pages**, choose
**GitHub Actions** as the source. The web job checks that setting on main
before uploading. The deployment script sends the artifact ID and Pages OIDC
token to GitHub and waits for the deployment to succeed.

### Auto-regenerated preview screenshots

The same `example-app.yml` workflow contains a `preview-regen` job that boots
the built example app in a headless Chromium via
[`browser-commander`](https://www.npmjs.com/package/browser-commander) +
Playwright and writes fresh screenshots to
`docs/screenshots/example-app/example-app-{locale}-{theme}.png` on each matching
push to `main` (and on `workflow_dispatch`). Any drift is committed back to
`main` so README/site images never go stale between releases. Screenshot-only
pushes do not match this workflow's path filter, while a protected-branch
fallback PR remains eligible for its required checks. The job runs in the
official Playwright container with the browser already installed, avoiding CI
stalls from live Chromium downloads.

The same script is available locally:

```bash
bun install --cwd examples/universal-app --frozen-lockfile
bun run example:web:preview-images
# Verbose probe of <html data-theme>, <html lang>, and PNG signatures:
PREVIEW_VERBOSE=1 bun run example:web:preview-images
```

The matrix defaults to `{en, ru} × {light, dark}`. The shipped example app
has no localization or theme toggle yet, so every cell currently renders
the same UI — when a fork adds either, the matrix produces real per-cell
variants without script edits.

### Broken Link Checker

The link checker workflow (`.github/workflows/links.yml`) validates all links in Markdown and HTML files:

1. **Detection**: Uses [lychee](https://github.com/lycheeverse/lychee-action) to walk the checkout for `.md` and `.html` files (respecting `.gitignore`, including dot directories such as `.changeset`)
2. **Transient re-check**: Links that failed with a transport error or an HTTP 429/5xx answer are retried with a capped wait before they count as broken; GitHub file links fall back to the contents API. Set `RECHECK_VERBOSE=true` to log every probe
3. **Web Archive fallback**: For any broken links found, automatically checks the [Wayback Machine](https://web.archive.org) for archived versions
4. **Actionable suggestions**: Reports one of three outcomes for each broken link:
   - **Archived**: Suggests the Web Archive URL as a replacement
   - **Not archived**: Clearly reports the link is unrecoverable
5. **Scheduled checks**: Runs weekly to catch links that break over time (even if no files changed)
6. **Issue creation**: On scheduled runs, creates a GitHub Issue with the full broken links report

Add regex patterns to `.lycheeignore` to exclude URLs from checks (e.g., local dev URLs, example.com, known rate-limited sites).

### Scripts Reference

| Script                               | Description                                           |
| ------------------------------------ | ----------------------------------------------------- |
| `bun test --timeout 30000`           | Run tests with Bun and a 30s per-test cap             |
| `npm run test:node`                  | Optional local Node.js test fallback (not run in CI)  |
| `bun run lint`                       | Check code with ESLint                                |
| `bun run lint:fix`                   | Fix ESLint issues automatically                       |
| `bun run format`                     | Format code with Prettier                             |
| `bun run format:check`               | Check formatting without changing files               |
| `bun run check`                      | Run all checks (lint + format)                        |
| `bun run example:web:dev`            | Start the universal app Vite dev server               |
| `bun run example:web:build`          | Build the universal app static web bundle             |
| `bun run example:web:preview-images` | Regenerate preview screenshots via browser-commander  |
| `bun run example:desktop:package`    | Package the Electron desktop app locally              |
| `bun run example:mobile:sync`        | Build and sync the app bundle into Capacitor projects |
| `bun run changeset`                  | Create a new changeset                                |

### Best Practices

The repository implements CI/CD best practices for AI-driven development. See [BEST-PRACTICES.md](docs/BEST-PRACTICES.md) for details on:

- File size limits for AI readability
- Automated formatting and linting
- Multi-runtime and cross-platform testing
- Changeset-based versioning
- Concurrency control for CI/CD pipelines

## Contributing

See [CONTRIBUTING.md](docs/CONTRIBUTING.md) for detailed contribution guidelines.

Quick steps:

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Make your changes
4. Create a changeset: `bun run changeset`
5. Commit your changes (pre-commit hooks will run automatically)
6. Push and create a Pull Request

## License

[Unlicense](LICENSE) - Public Domain

### Explicit macOS app removal and leftovers

`dss apps remove "/Users/me/Applications/Example.app"` previews removal;
`--yes` moves only that bundle to the macOS Trash. It never empties Trash or
removes support data. App identity and process activity are checked before
removal; symlinked paths, nested app components and App Store receipts are
refused. Use a vendor uninstaller first when one exists.

Chrome web apps should first be uninstalled using `chrome://apps`.
`--launcher-only` explicitly allows moving their launcher bundles to Trash;
it preserves Chrome's app registration, cookies, profiles and website data,
so Chrome may recreate the launcher. The command is separate from automatic
cache cleanup. Removed URL handlers may be recreated by their owning tool.

`dss apps leftovers` reports possible leftover Library files, including logs.
An absent bundle in standard application folders is only a clue: apps can live
elsewhere, and helpers or other apps can share data. Caches and logs are marked
`disposable-after-activity-check`; settings, application support, containers,
and saved state require a user decision. Every candidate remains read-only,
including disposable candidates. No leftover is safe to delete unconditionally;
logs may be needed for investigation. Inventory errors appear in the report.

### Platform-specific competitor comparison

See the [feature comparison tables](docs/research/platform-feature-comparison.md)
for dss and 30 competitors across Linux, macOS, FreeBSD, OpenBSD, NetBSD,
illumos and AIX. Capability, interface and safety-backend tables distinguish
implemented features, vendor documentation, partial coverage and unknowns.
The comparison is a sourced inventory, not a performance or superiority claim.

Cleanup attribution is labeled `(estimated)` whenever any credited bytes are
estimates, including command actions. Real clean also shows before/after
available space and its signed observed change on each affected filesystem.
Use that observed change for actual capacity recovery; shared extents, snapshots
and concurrent writes can make it differ from attributed cleanup. A material
difference produces a warning. Dry runs report estimated projections only.
