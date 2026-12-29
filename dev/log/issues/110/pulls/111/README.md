# CI investigation for [issue 110](https://github.com/link-foundation/disk-space-saviour/issues/110) and [PR 111](https://github.com/link-foundation/disk-space-saviour/pull/111)

## Findings and requirements

Two independent failures followed the push of `f7f9eef`. The release guard rejected a generated fallback image. Dependency Review correctly rejected a repository whose dependency graph was unavailable. A separate check of successful jobs found ten hidden lint warnings. Testing the workflow boundaries also found ways to accept incomplete security results and miss changes from an earlier failed push.

| Request                                                                                                                   | Work and verification                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check every listed run for errors, warnings and incorrect pass or fail decisions                                          | Reviewed six logs, job outcomes, annotations and the actual Git range. See the chronology and diagnostic index below.                                                                      |
| Fix the release failure without admitting untested changes                                                                | One preview inventory for generation, event filters and both release checks. Real history replay, release metadata regression, publication and push recovery tests.                        |
| Restore Security and distinguish access problems from failed checks                                                       | Enabled the repository graph with alerts, repeated the original comparison and reran the failed jobs. Tested invalid responses, PR fallback, required main checks and both npm locks.      |
| Eliminate hidden warnings and missed checks                                                                               | Full-warning ESLint before and after, CLI and option tests, two-push fixture and workflow history tests.                                                                                   |
| Compare all files, workflows and CI helpers in JavaScript then Python, apply relevant practices and report shared defects | Mode and content comparison across four trees, automation index, guide mapping and four upstream reproductions below.                                                                      |
| Plan and execute in a single PR                                                                                           | Implementation commits, tests, a patch changeset and this evidence are together in PR 111. No sub-issues, review requests or follow-up requirements appeared in the initial API snapshots. |

## Sequence on 29 December 2026, UTC

The CLI groups jobs in each log. Times below use the step timestamps. Line references are one-based in the original decompressed streams.

| Time              | Event and evidence                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 02:52:45          | Main advances to `f7f9eef` after [PR 109](https://github.com/link-foundation/disk-space-saviour/pull/109). Tests and example packaging start independently.                                                                                                                                                                                                                                |
| 02:52:54          | [Security](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487606), lines 170–175, gets HTTP 403 comparing `c2d46a2...f7f9eef`. Both CodeQL analyses and both lock audits succeed. Pipeline Status identifies dependency-review at 02:57:13, lines 5032–5033.                                                                                                      |
| 02:53–02:57       | [Broken Link Checker](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487541) reports 353 links, five exclusions and zero errors. [Workflows](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487605) passes the workflow checks. No warning annotations. Checks and release line 2769 records ten warnings suppressed on unchanged lines. |
| 02:57:18          | [Example app](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487587) writes [the five preview files](https://github.com/link-foundation/disk-space-saviour/commit/d4f62eb2e2b1dd45071abe219f11042e56a67fcd), confirmed at line 2541. Web, desktop, preview tools and Pages pass. Mobile jobs are disabled by their feature gates.                                 |
| 03:02:33–03:06:06 | All four test shards pass. [Checks and release](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487604) fetches main at 03:05:45. Lines 13910–13926 show the advance and the refusal to release. Lines 14211–14212 propagate the release error. Publication never started.                                                                                         |
| 03:08:59          | [Rerun unacquired jobs](https://github.com/link-foundation/disk-space-saviour/actions/runs/52438285115), line 167, correctly declines to retry a job that acquired a runner and failed in its script.                                                                                                                                                                                      |
| 08:45:43–08:51:30 | Issue opened, then draft PR at 08:49:51. The draft's Security run 52485135815 line 185 records the same 403. Its PR-only fallback audits pass. Run 52485135899 checks the placeholder.                                                                                                                                                                                                     |
| 09:00–09:04       | After graph activation the original comparison succeeds. [Security attempt 2](https://github.com/link-foundation/disk-space-saviour/actions/runs/52436487606/attempts/2) confirms access at line 174 and finishes green at 09:04:20.                                                                                                                                                       |

## Diagnosis, alternatives and reproduction

### Release after preview generation

The writer queue serializes pushes. Tests can still finish after an earlier writer advances main. The old pattern required a hyphen after `example-app`, excluded `example-app.png` and allowed arbitrary suffixes. The recovery path then treated a preview as possible version metadata and refused it. A single localized PNG in the old test hid the mismatch.

Compare `git diff --raw --no-renames f7f9eef d4f62eb`. With the old helper the complete five-file change fails the preview check. The replacement shares the generator's four English/Russian light/dark names and the fallback, watches the shared file on push and PR, verifies ancestry and checks NUL-delimited additions or edits to ordinary non-executable files. A deletion, mode change, unrelated PNG, mixed source edit or divergent branch requires fresh validation. This is a path and Git mode check. It does not authenticate the author or inspect image pixels. The same rule applies to fast-forward and final parent verification. Serializing the whole test matrix would delay independent jobs. Blindly rebasing would allow unchecked code into a release.

`ci-logs/local/replay.txt` records the real range. In a disposable Git repository the two pending changesets merged into one patch, versioning updated only release metadata and the publication check accepted 0.41.1 after the preview advance. See `release-fixture.log.gz`. No registry publish, production deployment or release push was performed.

### Dependency evidence

HTTP 403 alone is ambiguous. With administrative access the alerts endpoint returned 404 (disabled), the graph had zero manifests, comparison returned 403 and API quota remained. The workflow already had contents read access. GitHub documents that [enabling vulnerability alerts](https://docs.github.com/en/rest/repos/repos#enable-vulnerability-alerts) also enables the dependency graph. The repository setting was enabled with `gh api --method PUT repos/link-foundation/disk-space-saviour/vulnerability-alerts` (204). Alerts then returned 204, the graph listed eleven manifests and the identical [dependency comparison](https://docs.github.com/en/rest/dependency-graph/dependency-review) returned 200 with 215 changes. See `graph.json`, `graph-after.json.gz` and `graph-probe.txt`. No workflow acquired administrative permissions.

Keep the [dependency review action](https://github.com/actions/dependency-review-action) on PRs. For a genuine access denial require both high-severity fallback audits on PRs and fail main with recovery instructions. A blanket 403 exemption would hide rate limiting. A successful HTTP code with arbitrary JSON could also make main pass. The probe requires one array, allows an empty diff and checks each record. Malformed responses, transport errors and rate limits fail. Set `DEPENDENCY_GRAPH_VERBOSE=1` for endpoint, status and count diagnostics. The default is off.

A second false green arose when npm returned an error alongside an empty map, inconsistent totals or references without any concrete advisory. The audit now verifies the summary and resolves references backwards from identified advisories. A cycle with a route to evidence is valid. Missing evidence or installed versions fails the gate. Retain the repository's fixability policy for high and critical issues, including prepublication checks. Both current locks yielded zero blocking advisories. Reproduce with the mocked probes and report fixtures below. No repository setting needs to be disabled.

### Failed pushes and lint

Start from a successful main push, introduce a failing source change and follow it with a README-only push. Comparing just the second event returns `any-code-changed=false`. Compare against each workflow's most recent successful main push reachable from the event base. The fixture now selects the code too. This also keeps lint and dependency comparisons aligned with their own validation histories. Pagination skips unrelated and newer commits. If history cannot be read or no suitable ancestor exists, keep the whole event range. PRs compare the cumulative synthetic merge. See `base-red.log.gz`, `base-green.log.gz` and `bases.txt` (release then security).

Run `LINT_ALL_WARNINGS=1 bun run lint`. Eight source-history comment warnings included a version-like example. Current-behavior descriptions preserve the intent. Extracting optional list conversion reduced option complexity and splitting the CLI suite removed the oversized callback. No lint threshold changed. See `lint-before.log.gz` and `lint-after.log.gz`.

### Focused checks

Run from the repository root with the frozen Bun install. The first two failures are preserved in `red.log.gz`, the audit regression in `audit-red.log.gz` and the combined result in `focused.log.gz` (193 passing tests).

```sh
bun test tests/{release-metadata,release-publication,release-push-recovery,preview-drift,universal-app,compare-base,detect-code-changes,workflow-reliability,security-workflow,audit-fixable,issue-48-roots,cli,check-changesets,create-github-release,package-info,tag-prefix}.test.js
bun scripts/audit-fixable.mjs
(cd examples/universal-app && bun ../../scripts/audit-fixable.mjs)
node scripts/check-ci-workflows.mjs
LINT_ALL_WARNINGS=1 bun run lint
```

## Full-tree comparison

`upstream/files.tsv.gz` compares all 1,513 distinct paths, including tests, examples, experiments, documentation, historical evidence, locks and product files. Each cell is Git mode and blob ID or a dash for absence. Use `git ls-tree -r` at the recorded revisions to reproduce each column. `upstream/ci.tsv` extracts 233 candidates including all workflow, action, hook, rule and script paths, root configuration, changesets, manifests, locks and workflow tests. This evidence folder is excluded by using the implementation snapshot before the evidence commit.

| Tree                                                                                                                                      | Files | Same as local implementation | Same path, different mode or content | Absent locally |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----: | ---------------------------: | -----------------------------------: | -------------: |
| Baseline d4f62eb                                                                                                                          | 1,036 |                        1,017 |                                   19 |              0 |
| Implementation 23f9911                                                                                                                    | 1,040 |                        1,040 |                                    0 |              0 |
| [JavaScript](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/tree/454b633e495d842b9911106d26b712f3a43e50f6) |   584 |                          291 |                                  151 |            142 |
| [Python](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/tree/d22a817e26884b15314a2244057d44caa358c09f) |   355 |                            2 |                                   19 |            334 |

### Decisions by workflow family

- JavaScript release, example-app and security share the same integration boundaries. Reuse changesets, protected writer serialization, the read-only GitHub client and real Git fixtures. Enforce the complete preview inventory locally. Adapt npm-lock-audit's report validation to both existing lock jobs and keep the single trusted publisher.
- JavaScript-first example and gate demonstrate another package layout. Preserve the project's frozen Bun install, local Node and Deno support, setup action, Docker coverage and manual release modes. The raw digest handoff needs no ZIP transport or new artifact dependencies.
- Both templates have links, workflows and rerun-unacquired jobs. Retain the existing Lychee recheck, shell and workflow analysis, status coverage and bounded runner recovery. The original successful jobs and acquisition log support their current classifications.
- Python security, dependency-audit and release offer comparison, validation and recovery patterns. Apply those controls to the JavaScript locks and publication. The only Python source is an experiment. There is no Python package, uv lock, PyPI publish, Sphinx site or Dependabot update schedule for the Python docs and dependabot-health workflows to operate on. The example app already deploys to Pages.
- Shared problems were reproduced upstream with workarounds and code suggestions. See [JavaScript preview handling](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/415), [JavaScript push ranges](https://github.com/link-foundation/js-ai-driven-development-pipeline-template/issues/416), [Python comparison validation](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/issues/210#issuecomment-8180250039) and [Python push ranges](https://github.com/link-foundation/python-ai-driven-development-pipeline-template/issues/237). The upstream folder preserves reports and reproduction logs.

### [CI/CD practice guide](https://github.com/link-assistant/hive-mind/blob/0076dd113f08b9036d262848cfa8843a9ef8ba85/docs/CI-CD-BEST-PRACTICES.md)

| Sections                                 | Application and evidence                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Relevant changes                      | Widen main comparisons, watch preview inputs and preserve merge-based PR selection. Detector, history and workflow tests.                                                               |
| 2–4. Size, formatting, static checks     | 1,500-line gate, Prettier, duplicate detection, syntax checks and full-warning ESLint. Lint and Format Check and local logs.                                                            |
| 5. Fast failure                          | Fast prerequisites before test shards, independent security matrix and required status checks. Workflow reliability tests.                                                              |
| 6–8. Versioning, merge validation, hooks | Patch fragment, real merge comparison, Husky and lint-staged. Version fixture and changeset tests.                                                                                      |
| 9–10. Release and concurrency            | Attested metadata, OIDC, registry verification and installed-package smoke checks. Keep SHA-scoped pushes, distinct ready runs and shared writer queue. Publication and recovery tests. |
| 11–12. Secrets and documentation         | Secretlint scans tracked files and compressed evidence. Documentation validation, Lychee and archive recheck guard links.                                                               |
| 13–14. Containers and workflow lint      | Native amd64 and arm64 builds with digest checks. Pinned actionlint, ShellCheck, zizmor and policy checks in Workflows.                                                                 |
| 15–16. Audits and publishability         | Enforce valid dependency evidence, audit both locks and keep deprecation checks, credential preflight, pack budget and Pages availability checks.                                       |
| 17. External failures                    | Separate repository configuration, service errors, runner failures and real release drift. Diagnostics stay opt-in.                                                                     |

## Evidence index

`ci-logs/` holds the initial issue, sub-issue and discussion snapshots, GitHub CLI logs, job tables, check annotations and a diagnostic index of workflow commands and hidden warning summaries. The original Security log is preserved separately from attempt 2. To inspect the failing release use `gzip -dc ci-logs/52436487604.log.gz | sed -n '13910,13926p'`. The local folder contains normalized checkout paths and includes intentional test failures. The PR links verification runs for the final revision so archiving their results does not trigger a new revision.
