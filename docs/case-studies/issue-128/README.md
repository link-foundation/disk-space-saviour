# What a completed scan can establish

[Issue 128](https://github.com/link-foundation/disk-space-saviour/issues/128)
collects sixteen reports against 0.41.1. They involve three different questions.
Which locations did DSS inspect? How many of their blocks could disappear?
Which operations did the user authorize? The scanner, cleanup planner and
gap reporter now preserve those distinctions.

## Requirements, decisions and regression cases

Run the named test files under `tests/` with `bun test`. The fixtures use
temporary directories, injected command results and the container shell
adapter. They exercise the reported conditions without requiring the
original private home directory or container fleet.

### Runtime and scan scheduling

- **112 — cancellation under parallel sizing.** Run 12 concurrent
  `LocalEnv.quickUsage` calls with one scan signal. Each process previously
  registered its own abort listener. Raising the warning threshold would
  obscure leaks. A shared subscription dispatches cancellation to every
  child and detaches on the last exit. `issue-112.test.js` measures peak
  and final listener counts and checks success, timeout and group abort.
  The warning alone did not establish a persistent leak.
- **114 — install at the advertised minimum.** Both
  [lino-objects-codec 1.3.0](https://registry.npmjs.org/lino-objects-codec/1.3.0)
  and [1.3.5](https://registry.npmjs.org/lino-objects-codec/1.3.5) require
  Node 22. Pinning the bottom of the existing range would still exclude
  Node 20. Align the manifest, lock and docs and keep Bun as the default.
  `package-manager.test.js` checks metadata. Running
  `bash experiments/strict-install.sh` with Node 22.0.0 and npm 10.5.1
  packed DSS and installed it outside the checkout with engine checks
  enforced and no consumer lockfile. The installed CLI printed its version.
- **117 — avoid starvation and identify expensive work.** A single rule
  could queue every path ahead of the other scanners. A concurrency limiter
  such as [p-limit](https://github.com/sindresorhus/p-limit) bounds active
  calls but still lets one producer fill the queue. Use the existing scan
  budget, yield large rules to later scanners, rotate sizing in batches of
  32, and delay catch-all temporary clone discovery until earlier rules
  have claimed their paths. Progress and budget failures identify the rule,
  phase and remaining paths once known. `--safe-only` avoids expanding
  higher-tier global rules. `issue-117.test.js` checks scanner order and a
  73-member aggregate. No partial aggregate authorizes a command. The six
  grouped scans in the follow-up used different filters and Node versions.
  They cannot isolate the original slow rule.

### Docker discovery and accounting

- **113 — explain recursion independently of filesystem success.** Inject
  different results from nested `docker info` after a working shell probe.
  Replace the ambiguous null result with per-container outcomes for absent
  CLI or socket, duplicates with the matching environment, distinct daemons,
  depth limits, denial, timeouts and malformed replies. Expected absences
  end recursion normally. Unexpected failures produce partial coverage and
  scanning continues without copying potentially sensitive stderr.
  `issue-113.test.js` checks these outcomes and sibling discovery.
- **115 — separate visible bytes from writable bytes.** The Linux VM's
  memory and upper directory cannot be established from the macOS client.
  [Docker's storage model](https://docs.docker.com/engine/storage/drivers/)
  allows a merged path to consist entirely of shared image data. Keep the
  Linux memory and file limits. On Desktop expose an unsupported measurement
  with a reason and exclude it from both safe totals and cleanup.
  `issue-113.test.js` models a macOS client with a Linux daemon, compares
  scan and preview and checks that no diff ran. Non-root scope is explicit
  even when the requested rules finish. Nested Docker CI exercises a live
  child daemon beyond the shared-daemon case in the follow-up.
- **118 — count lost running targets.** Stop a discovered container before
  exec or leave it running without a usable shell. Recheck ambiguous state,
  report skipped counts and reasons in diagnostics and errors, and leave
  the container untouched. `issue-113.test.js` checks both cases and the
  absence of start, stop and remove operations.
- **127 — honor a known size bound.** With a 1 MiB filter, a 360,448-byte
  merged path cannot qualify even if its writable portion is unknown.
  `issue-113.test.js` checks that case, the exact threshold, unknown total
  size and separately pinned image bytes. Only a missing reliable bound
  needs the unknown-total exception.

### Recovery, age and read-only operation

- **116 — protect run-log ZIPs.** An old or new archive can be the last
  copy. Automatic API checks could leak identifiers and remote access can
  change after a check. Require explicit `--remove-run-logs` or interactive
  consent, including for legacy reports. `upload-and-run-log-caches.test.js`
  exercises deleted, expired and inaccessible logs without a network probe.
- **120 — separate formal-ai storage.** A single parent action mixed
  datasets with offline and active homes. Classify each child, including
  Wikidata, Wiktionary variants, ephemeral homes and unknown artifacts.
  The [formal-ai project](https://github.com/link-assistant/formal-ai)
  also generates derived data. A dataset directory name cannot prove the
  provenance, recovery or exclusive ownership of every file. Keep all
  groups report-only, including old sessions, credentials, logs and daemon
  state. Block legacy parent removal and nested cleanup. `issue-120.test.js`
  combines idle data, a live home and old history.
- **121 — attribute macOS application state.** Match versioned Codex
  thread databases and sidecars. Separate Meta Sovereign snapshot names
  from primary state, media, logs and runtime releases. A PID gives no
  proof of abandonment. Separate Qoder shared indexes and cache from
  ordinary editor caches. Limit Zoom attribution to the named CEF archive
  directory. Hold these paths for manual verification. `issue-120.test.js`
  checks busy applications, open files, unknown versions and siblings
  including profiles, Widevine and revocation data.
- **122 — enforce an explicit age across scan and cleanup.** Backdate a
  cache, then rewrite one descendant without changing its parent's mtime.
  Quick directory sizing and old cache entries can miss that write. Require
  fresh recursive timestamps, preserve the requested window in saved plans
  and recheck before deletion. Use scoped path removal where supported.
  Hold commands that cannot enforce the window. `issue-122.test.js` covers
  real removal in a fixture, preview, aggregate, native command, old JSON,
  warm cache and shell paths.
- **123 — identify alternate stores without invoking the default manager.**
  Look for Hive native and versioned CLI install caches even without exported
  variables, configured Bun roots and Corepack v1 stores. Leave adjacent
  binaries and installed dependencies alone. [Bun can use hard links](https://bun.com/docs/pm/global-cache)
  and [Corepack supports offline use](https://github.com/nodejs/corepack#offline-workflow).
  Without proof that references, links and offline pins are disposable,
  report sizes only. `issue-120.test.js` checks custom and inactive roots,
  open paths, hard links and symlinks. The same container layer accounting
  and blockers apply to these rules.
- **124 — prevent read-only probes from populating caches.** A package
  manager dry run can initialize its own API data. Omit both Homebrew
  commands, report an unavailable estimate and retain independent directory
  sizing. `issue-124.test.js` rejects any brew execution. The controlled
  experiment below separates the two commands.

### Interpreting evidence

- **119 — qualify gap reports.** Compare a full scan, a subsequent narrow
  dry run and a budget failure. Keep the latest audit default and allow
  `--baseline FILE`. Include age, filters, roots, errors and limitations.
  Preserve recognition of protected paths and current versions outside
  the cleanup plan. Missing evidence goes into `unverified`, excluded
  from gap totals and issue creation. `issue-119.test.js` also checks a
  broader rescan intersected with saved item IDs.
- **125 — keep access limits visible.** Inject three WebKit EPERM errors
  and repeat a private directory skip. Count distinct skipped paths,
  attribute affected rules and include categories, codes, limited scopes
  and retry guidance in scan and audit output. OS protections can persist
  with Full Disk Access. `issue-125.test.js` checks a completed scanner loop
  and a preview with no incomplete scanners.
- **126 — distinguish APFS coverage.** Match a fixed cache on Data with
  no project traversal. Keep project status separate, show selected
  locations and exclude internal auxiliary mounts from wider-search
  suggestions. `issue-126.test.js` and `issue-99-drives.test.js` also
  cover a genuine second data volume.

## Homebrew experiment

Run `bash experiments/homebrew-scan.sh` with Bun and Docker. The script
starts a disposable Homebrew container without host mounts, sets a known
cache path, disables analytics and removes the container on exit. It samples
the network counters inside the container, Docker's writable size and changed
paths. The scan selects only the system scanner and performs no cleanup.
The last two controls invoke the former probes separately.

[Recorded Linux CI run](https://github.com/link-foundation/disk-space-saviour/actions/runs/52744753428/job/163247022960)

| Observation              | Cache KiB | Writable bytes | Received bytes | Sent bytes | Changed paths |
| ------------------------ | --------: | -------------: | -------------: | ---------: | ------------: |
| Initial                  |    absent |              0 |            200 |         42 |             0 |
| Idle control             |    absent |              0 |            736 |        126 |             0 |
| Fresh recursive DSS scan |    absent |              0 |            806 |        126 |             0 |
| brew --prefix            |    absent |              0 |            806 |        126 |             0 |
| brew cleanup --dry-run   |    42,304 |     40,472,068 |      4,370,153 |     18,862 |         1,060 |

Counters are cumulative and include background traffic. During the DSS
scan 70 bytes arrived and no bytes were sent. The dry run announced a
Homebrew API download and created 1,052 Homebrew-related paths.
[Homebrew documents API metadata refreshes](https://docs.brew.sh/Manpage).
This confirms a mechanism for the reported effect. It cannot attribute
activity on the original machine or guarantee identical byte counts with
other images, cache ages or network conditions.
