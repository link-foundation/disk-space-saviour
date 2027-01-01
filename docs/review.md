# One-time reviewed cleanup

Use ordinary `clean --dry-run` first. Its `skippedSelections` explain empty plans.
Compare `sourceCoverage`, current `coverage` and `ruleSummary`. A filtered scan,
denied directory or unavailable metadata probe leaves gaps. Private directory
counts from separate scans may overlap. A missing offline Homebrew estimate
stays unknown. Ordinary clean supports safe and moderate tiers. Aggressive
is reserved for emergency. Approval-only bytes (including Actions archives)
still require their specific options.

## Select and confirm

```sh
dss clean --force --no-docker --only formal-ai-cache --dry-run --json
dss clean --force --no-docker --only formal-ai-cache
```

The second command on a terminal displays numbered checkboxes. Enter numbers
separated by commas, inspect the resulting plan and confirm. Blank cancels.
Without a terminal the default is preview. Force includes small entries,
report-only storage and blocked items. It can override tier, age and scan-time
policy. It can destroy unique files. It never stops processes. `--yes` alone
cannot approve force. Use a fresh review after any change.

```sh
dss clean --force --no-docker --only formal-ai-cache --review-legacy \
  --include "$HOME/.cache/formal-ai/wikidata" --omit "$KEEP_FILE" \
  --save-plan review.json --json
# Inspect review.json and use the exact review digest printed on stderr.
dss clean --force --no-docker --only formal-ai-cache \
  --apply-plan review.json --approve "$DIGEST" --yes --json
```

Set KEEP_FILE to an absolute path to preserve. Plans are private, created
exclusively and contain local paths. Only approve plans from a trusted source.
The digest binds the parsed plan, including scope and file proofs. Repeat
discovery flags and separate ordinary consent flags when applying. Legacy and
runtime selections are in the plan. An interrupted apply leaves an audit.
Rescan before deciding what remains. There is no rollback.

- Repeat `--include` with a row ID, discovery ID, absolute host path,
  `rule:NAME` or explicit `all`. Repeated `--omit` excludes entire branches
  even under a selected parent. Parent IDs link tree rows. Large legacy lists
  group files by prefix with one space-separated line per file in `members`.
  Select a member by its individual ID or path to expand it.
- Add `--from REPORT` to intersect the fresh scan with old discovery IDs.
  Omit it to include sources filtered out of the earlier scan.
- For nested environments use `dss docker clean --recursive --force --dry-run`
  and select environment-specific IDs. Rule and all selectors span the chosen
  environments. DSS checks Docker daemon, container and start identity.
  Exact stopped-container and unused-image operations use ordinary safeguards.
  A native prune without fixed membership has no force action.
- File review requires Python 3 with POSIX descriptor operations in the target,
  Linux procfs or macOS ps and lsof, and Git for plugins. Missing visibility,
  mounts, links, changed identity and unsafe ownership can block deletion.
  If no supported action is shown, resolve the hold and rescan. Checks are
  snapshots. Keep writers quiescent during apply. Even descriptor-relative
  unlink cannot atomically exclude a racing same-user writer.
- Read per-target status, holds and checks even on partial failure. Logical
  lengths and allocated file blocks exclude directory overhead. Free-space
  deltas per filesystem include concurrent changes and may differ because of
  snapshots or shared blocks. Container-visible allocation does not predict
  Docker Desktop VM shrinkage or stopped-container savings.

## formal-ai sources and recovery

DSS checks home cache, Library/Caches, XDG and FORMAL_AI_CACHE_DIR layouts.
Use `--include rule:formal-ai-cache` for all sources, an individual bucket
for one, `--unused-for 30d` for verified last use or `--trim 1G` to select
whole files until the allocated-byte target is met. Individual records with
known use are ordered oldest first within each environment. Large legacy
groups use filename order. No limits or recurring jobs change.

The optional local inventory adapter reads `inventory.json` at the cache
root. This is a proposed DSS input while the upstream
[usage index](https://github.com/link-assistant/formal-ai/issues/1725) and
[one-time cleanup](https://github.com/link-assistant/formal-ai/issues/1726)
are under discussion. No provider installation or network request is needed.
Schema `formal-ai/cache/v1` uses an `entries` object keyed by relative file
path. Each record requires `exclusive: true`, `pinned: false`, a successful
use timestamp `lastUseMs`, an absolute independent `offlineCopy` outside
the cache and matching `sha256`. Unsupported schemas stay protected.

Without records, `--review-legacy` explicitly accepts possible permanent
offline loss for single-link, owned, directly contained 40-hex JSON files
in wikidata, wiktionary, wiktionary-ru, wiktionary-render, wiktionary-reverse,
wiktionary-pivot, rnc-frequency, ruwiki-context, ruwiki-frequency, http and
tatoeba. Names and mtime prove neither last use nor recovery. Source, entry
and root lock files block removal.

For isolated homes add `--runtime` and select each exact component ID.
Current and rollback releases stay protected. An obsolete release needs
valid selection history, install and daemon locks and matching shared
release files. A plugin checkout needs its lock, revision marker, clean
Git state, origin and matching offline shared checkout. DSS expects
`.tmp/plugins.sync.lock` and `.tmp/plugins.sha` beside the checkout. It leaves
markers, settings, sessions, logs, other home state and shared installations
alone. A missing lock or source means no supported deletion. Review checks
home activity and service generations, then reports protected file metadata
changes and remaining targets. A live unrelated client can stay running.
