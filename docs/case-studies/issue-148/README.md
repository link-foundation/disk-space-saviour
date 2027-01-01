# Issue 148 — preview and inventory safeguards

All five observations came from partial scans on macOS 0.44.0. Occupied
bytes in a checkout, installation or update do not establish recoverable
space. The tests use disposable fixtures and do not touch actual applications.

## 143 — Docker Desktop update lifecycle

A temporary file was used as a required process working directory. A backend
running elsewhere therefore blocked the staged download but missed the delta.
[Docker's settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/)
allow background download. They give no guarantee that a staged app, an
installed target build or an old timestamp makes a patch expendable during
installation or rollback. Comparing CFBundleVersion alone would require that
guarantee. Keep every delta and staged application with an Info.plist, check
Docker globally and check handles separately. Recheck at cleanup, including
saved plans. The ordinary idle image rule remains available.

Reproduce with an aged Docker-242831 (249122).delta and Docker.dmg under
TMPDIR/DockerDesktopUpdates and a backend working elsewhere. Stage a
Docker.app under Library/Application Support/com.docker.install/in_progress,
then move it to Applications. See tests/issue-143.test.js for active, open,
idle, staged and completed states and a change between scan and removal.

## 144 — nested review checkouts

Project depth never changed the two global globs. Recursive globs could
select an enclosing tree or duplicate a child. The host temporary preset
uses the existing device-aware, depth-limited directory walker, prunes
checkout children, respects exclusions and ignores child symlinks. It
reports occupied bytes, depth and blockers, including linked worktrees.
It performs no new remote requests or cleanup. Local tracking refs cannot
prove that the remote still serves the objects.

[Git status](https://git-scm.com/docs/git-status) requires --ignored for
ignored files. Reuse the isolated Git inspector for status, local branches,
tags, stashes and worktree metadata. Preserve ordinary shallow remote checks
and include tags and ignored files there too. Compare a shallow sibling to
TMPDIR/job/review/test/repo with the same age using --temp-projects at
depths 3 and 4. tests/issue-144.test.js uses local clones with HTTPS origins,
staged, untracked and ignored data, a linked checkout and an active local repo.

## 145 — partial Python cache cleanup

Removing a whole cache could discard the only remaining copy of a module.
Use [PEP 488](https://peps.python.org/pep-0488/) tagged names including
optimization suffixes. Require a regular .py source in the parent and a
regular cache file. Keep the directory and report exceptions. Apply the
size filter to the original cache and measure just the selected files for
the plan. Repeat the checks on preview and immediately before removal.
tests/issue-145.test.js mixes valid files, orphans, a link, unrelated
content and a source removed after scanning. Other Python tool caches
retain their own directory behavior.

## 146 — tool and runtime inventory

[Node release archives](https://nodejs.org/dist/v22.14.0/) identify the
distribution naming pattern. Check for bin/node, exclude manager layouts,
inspect commands and global modules and identify external or unresolved links.
Never run a discovered binary. Check consumers and retain the runtime.
Inspect Git metadata at cache-root/tool/src using the same local checks as
temporary checkouts. A clean worktree and a local tracking ref cannot prove
recovery. tests/issue-144.test.js covers custom CLIs, external links, a
manager installation, a running consumer and a clean repo missing its tracking
ref. Generic force review cannot bypass these recovery checks.

## 147 — JSON preview progress and probe costs

The cleaner forced a complete process and handle refresh for each item.
[ps-list](https://github.com/sindresorhus/ps-list) enumerates processes but
would still require separate handle evidence. Reuse DSS's existing two-second
liveness snapshot per environment for previews. Keep forced refreshes on
apply. A five-second stderr timer works even during a single slow query.
Audit timings record process and handle probe counts and durations separately.

Run `node experiments/preview-probes.mjs` with 470 small directories.
On the Linux fixture the old code called each mock 470 times and the new
code called each once within one refresh interval. This isolates invocation
counts. It does not measure real ps or lsof cost or attribute the entire
reported 294 seconds to them. tests/issue-147.test.js exercises the timer,
parses stdout and checks fresh apply probes.
