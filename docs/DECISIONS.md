# Decision log and session record

This document is the durable record of the key decisions, operator notes, and
working agreements for the **full requirements audit** of disk-space-saviour
(dss). It exists so that if the team forgets what was decided or what is being
done, the answer is always here, committed in the pull request. It is
intentionally a log: entries are appended, never rewritten, so the history of
the decision is preserved.

- **Source session:** opencode session `ses_d9e360a5bffeaaCX0UvsvCr0bx`
  (directory `/home/konard`, agent `build`, model `strata/qwen`).
- **Recorded:** 2026-12-12.
- **Companion record:** the Formal AI repository keeps the matching architect
  note and meta-algorithm plan in its own pull request
  (`link-assistant/formal-ai`, branch `orchestrated-requirements-audit`).

## How to read this log

Each numbered decision states the decision, the reason, and where it is
enforced. Operator notes are quoted verbatim from the session so the original
intent is never lost. "Current state" and "Roadmap" are snapshots updated as
work progresses; the decision entries above them are frozen.

## Goal and scope

Run a full requirements audit over the **entire dss history and repository**
(every issue #1–#82, every pull request #2–#94, README, docs, CHANGELOG, tags).
Produce `docs/REQUIREMENTS.md` that honestly describes the delivered state of
every discovered requirement. CI/CD must **fail** until every requirement is
fully delivered — planned or deferred requirements are **not** an allowed
passing state. Deliver all undelivered requirements using **Formal AI** as the
working agent, and improve Formal AI's meta-algorithm in a parallel pull
request so it can perform the small tasks the dss pull request needs.

## Operator notes (verbatim, chronological)

The following are the operator's directives that shape this work, quoted from
the source session. They are the authoritative statement of intent.

1. Install and verify the tool, report gaps as issues:

   > "install me our tool, and double check it works as expected in dry mode,
   > if something is wrong or it works not correctly (something is missing in
   > what it finds) we report issues to our repository."

2. Umbrella issue with modern GitHub features:

   > "Add all open issues to umbrella issue" · "It must be clearly marked
   > bug/feature, sub issues, blockers and so on using modern GitHub features."

3. Bun-first testing:

   > "In our project we should go away from nodejs testing, instead we should
   > focus on bun-first approach." · "As it will give us more performance"

4. Links notation conventions:

   > "In link notation we don't do like `-:` and use `term:` only if it is
   > unique per file and so on, mostly we can avoid using definite terms unless
   > we define them and use in the same file."

5. All issues closed, PRs merged, CI green:

   > "End results all issues should be with linked pull requests, pull requests
   > merged, all CI/CD green in pull requests and in main branch"

6. The audit directive (the core of this work):

   > "Next we do full requirements audit, and create REQUIREMENTS.md document in
   > docs, we structure it to fairly describe current state of all delivered
   > requirements, and also all planned requirements, CI/CD must fail if any of
   > requirements are not delivered. So we use all closes issues, comments to
   > them, to pull requests and so on, and try to use
   > https://github.com/link-assistant/formal-ai, we install cargo version
   > locally, and copy source code to tmp directory, and we use Formal AI as
   > subagent via agent/cli, opencode cli in autonomous mode, we should use it
   > for code discovery, code changes, fact checking, requirements assesment
   > and so on. We try cargo version globally first for small task, if it fail
   > we go and use JavaScript version executed from source if it also fails, we
   > fix it in place, prerably making them general. Formal AI is our endevour to
   > automate how programmers did the coding previously and our end goal is to
   > make it actually capable of coding itself. For now we experiment with it on
   > our simple project like dss. So we open pull request in dss, and also in
   > Formal AI."

7. No planned requirements; one PR each; orchestrator role:

   > "Planned requirements are not allowed, so CI/CD will remind us we didn't
   > finish something, so we keep looping until all discovered previous
   > requirements are fully delivered (honest answer on each one). Scope is the
   > entire history of dss repository and entire repository. One PR in dss to
   > actually deliver everything that was not delivered and one PR in formal-ai
   > to actually improve its meta algorithm to be capable of doing all small
   > tasks withing dss PR, we try with smallest possible tasks and escalate to
   > bigger tasks only if small tasks are stable and obviously work. So you try
   > read and write everything using Formal AI itself, except when he is not
   > capable of doing changes in his own repository, so you will do it yourself,
   > so you prefere here to be an orchestror, unless absolutely nessesary to do
   > anything yourself. Formal AI should be accessed via opencode/agent
   > (formal-ai with agent/opencode - commands), that means we improve general
   > thinking and reasoning algorithm, not adding some hardcoded or special way
   > to do things. We operate Formal AI by using natural language in English.
   > All that also goes to architect note."

8. Disk space — move heavy artifacts to the secondary drive:

   > "Lets put formal ai repository in ~/Archive, that is other drive, and
   > delete it from main drive, we have disk space almost finished because of
   > formal ai repository + rust cache. Use temporary directory there also."

9. lindera workaround issue (tracking only, not developed in this scope):

   > "We also need to create issue with workaround in Formal AI, so we find a way
   > to actually download all dependencies to compile cargo crate locally, we
   > also should ask Formal AI to have prebuilt binary for ubuntu/kubuntu and
   > macos ... and we should also ask in the issue to think of long term
   > replacement for lindera ... But that issue we will not develop in this
   > scope, our goal was just get Formal AI compiled and continue working."

10. Model selector is a bug, fix on the way:

    > "`formalai/formal-ai` looks like a bug, we fix it on the way, the model
    > name must be `link-assistant/formal-ai` or `formal-ai` by default, we can
    > have previous name also be supported for compatibility, but defaults
    > should be updated, that is added to scope of our Formal AI pull request."

11. PRs open and inspectable early:

    > "Also make sure pull requests in Formal AI and dss are open and
    > inspectable, so the work progress is visible."

12. Use the core `with` infrastructure commands; fix them if broken:

    > "But you didn't use `formal-ai with opencode` and `formal-ai with agent`
    > commands? They setup temporary config. Use them, these are core
    > infrastructure commands if they don't work we fix them."

13. Report the OpenCode bug; use global config meanwhile; two servers; JS-first:

    > "That must be issue reported to OpenCode itself, also, there must be a way
    > to make temporary configuration, while the issue is open we can continue
    > with global configuration, we start cargo Formal AI server on one port,
    > and javascript server when needed to debug on another port. And in Formal
    > AI pull request we focus on JavaScript changes first, only after
    > everything works as expected we go with translation to Rust. Please solve
    > infrastructure question and start working as orchestrator for Formal AI
    > and qwen models, so you focus on coordinating, and Formal AI fixes can be
    > applied using itself, and if it fails with qwen model, so we learn in
    > Formal AI how to code dss and itself."

14. Record decisions in the PRs:
    > "Also find this conversation of opencode (this session), and make sure we
    > have everything about key desicisions, my notes and so on recordered where
    > relevant in both Formal AI and dss PRs, so if we forget what we decided or
    > what we doing we can always reference these markdown documents committed
    > in PRs."

## Key decisions

### D1. CI gate semantics are strict

Every discovered requirement must be delivered for CI to pass. A requirement
marked "planned" or "deferred" is a **failing** state, not a passing one. The
gate is a reminder loop: CI fails, we deliver, we re-run, until the backlog is
empty and every requirement has an honest "delivered" answer.
**Enforced by:** `docs/REQUIREMENTS.md` plus a CI check that parses it and fails
on any non-delivered requirement.

### D2. Scope is the entire repository history

All issues (#1–#82), all pull requests (#2–#94), README, docs, CHANGELOG, and
tags are in scope. The audit corpus is collected under the working temp
directory and every requirement is traced back to its source issue/PR/comment.

### D3. One pull request per repository

Exactly one PR in dss (deliver everything not yet delivered) and exactly one PR
in formal-ai (improve the meta-algorithm to do the dss PR's small tasks). The
PRs are opened as drafts early so progress is visible, and kept updated.

### D4. The assistant is an orchestrator; Formal AI does the work

The assistant coordinates; Formal AI reads and writes. The assistant only acts
directly when absolutely necessary (e.g. Formal AI cannot change its own
repository). Formal AI is driven through natural-language English via the
`formal-ai with opencode` / `formal-ai with agent` commands and
`formal-ai agent run/dispatch`.

### D5. Smallest tasks first, escalate only on stability

The task ladder starts with the smallest possible tasks (T0 greeting, T1
read-only question, T2 small file write, T3 audit inventory, T4 REQUIREMENTS.md

- CI gate). Bigger tasks are only attempted once small tasks are stable and
  obviously work.

### D6. Fallback chain: cargo → JavaScript-from-source → fix in place

For each task, try the cargo/Rust build first; if it fails, run the JavaScript
version from source; if that fails, fix it in place, preferably making the fix
general (no hardcoded, special-purpose paths).

### D7. Qwen local model as fallback and comparison

The Qwen4 local model (`strata`, http://127.0.0.1:9932/v1) runs the same task
when Formal AI fails; its conversation log is studied to guide a similar-or-better
approach in Formal AI. This is legally clean (local model). The process teaches
Formal AI how to code dss and itself.

### D8. Fact checking draws on trusted internet sources

Requirements checking and fact checking collect general knowledge from the
internet starting from trusted sources.

### D9. Disk layout — heavy artifacts live on the secondary drive

The formal-ai repository, the Rust build cache, and all temp work live under
`~/Archive` (the secondary drive), not the nearly-full main drive.
`/tmp/opencode` is a symlink to `~/Archive/tmp/opencode` so existing paths keep
working. The cargo target dir is `~/Archive/tmp/formal-ai-target`.

### D10. The model selector default is fixed

`formalai/formal-ai` is treated as a bug. The default model name becomes
`link-assistant/formal-ai` or plain `formal-ai`; `formalai/*` is kept only as a
compatibility alias. This is in scope for the formal-ai pull request.

### D11. The OpenCode temporary-config bug is reported upstream

`formal-ai with opencode` injects a temporary provider config via the
`OPENCODE_CONFIG` / `OPENCODE_CONFIG_DIR` environment variables, but opencode's
background service ignores them (only `--standalone` honours them). This is
reported to `anomalyco/opencode`. **While the issue is open**, the workaround is
global configuration: `formal-ai with --global opencode` writes the provider into
the real `~/.config/opencode/opencode.json`, which opencode reads normally.

### D12. Two servers on separate ports

The cargo/Rust formal-ai server runs on one port (8080, with `--agent-mode`) as
the main server. The JavaScript formal-ai server (`node js/server/main.mjs`)
runs on another port (8081) when needed to debug JavaScript changes.

### D13. JavaScript-first in the formal-ai pull request

Formal AI pull-request changes are made in JavaScript first. Only after
everything works as expected is the change translated to Rust. This matches the
existing formal-ai doctrine
(`docs/architect-notes/2026-10-06-javascript-first-full-parity.md`).

### D14. Carried-forward process constraints

These constraints from earlier dss work still apply to the audit PR:

- CI runs Bun tests only (`test:node` is optional/guarded).
- Exactly ONE changeset per code PR (docs-only changes are exempt).
- Prettier: single quotes, 80-column, trailing newline.
- ESLint: complexity ≤ 15, max-lines-per-function ≤ 150.
- Links Notation output conventions (reports and config use nested indented
  links notation; definite `term:` only when unique per file).

## Current state (snapshot)

- dss `main` at `a412811` (0.37.0); npm latest 0.37.0; all issues and PRs
  closed/merged; main CI green. This is the clean starting point for the audit.
- formal-ai `main` at `66d3a1913` (v0.359.9); compiled with the vendored
  lindera-jieba tarball workaround (tracked in formal-ai issue #1708).
- Audit corpus collected: 54 issues (all closed) with comments, 39 merged PRs
  plus closed PR #94, 253 commits, changelog/README/docs/tags.
- Cargo build succeeded; `formal-ai` v0.359.9 debug binary runs.
- **Infrastructure is set up (T0 verified end-to-end):**
  - The Rust formal-ai server runs on `127.0.0.1:8080` with `--agent-mode` and
    answers `hi` with "Hi, how may I help you?".
  - The JavaScript formal-ai server runs on `127.0.0.1:8081` with `--agent-mode`
    and answers identically (for debugging JavaScript changes).
  - The global opencode config was wired with `formal-ai with --global opencode`
    (provider `formalai`, baseURL `http://127.0.0.1:8080/api/openai/v1`), and
    `opencode run -m formalai/formal-ai "hi"` returns the greeting.
  - The OpenCode temporary-config bug was verified (daemon ignores
    `OPENCODE_CONFIG_CONTENT`; `--standalone` honours it) and reported upstream
    at `anomalyco/opencode` issue #70374.
- Branches and draft pull requests are open and inspectable: dss `requirements-audit`
  → PR #95; formal-ai `orchestrated-requirements-audit` → PR #1710.

## Roadmap

1. Open draft pull requests in both repositories (this document + the Formal AI
   architect note) so progress is visible.
2. Solve the infrastructure: global-config workaround for opencode, the two
   servers, and the upstream OpenCode bug report.
3. Climb the task ladder T0 → T4 with Formal AI, falling back to qwen and
   studying its logs when Formal AI fails.
4. Build `docs/REQUIREMENTS.md` from the audit corpus with an honest delivered /
   not-delivered status for every requirement, and wire the CI gate that fails
   on any non-delivered requirement.
5. Deliver every undelivered requirement through Formal AI (JS-first in the
   formal-ai repo, translated to Rust once stable), looping until the backlog is
   empty.
6. Keep both pull requests updated and inspectable throughout.

## References

- Audit corpus: working temp directory `audit-corpus/` (issues, PRs, commits,
  changelog, README, docs, tags).
- Task ladder: `tasks/task-ladder.md` (T0–T4 plus the model-selector scope).
- Formal AI meta-algorithm: `link-assistant/formal-ai` `docs/meta-algorithm.md`
  and GOALS.md issues #1550–#1554 (especially #1554, replace every hardcoded
  solution with meta-algorithm output).
- Formal AI architect note: this pull request's
  `docs/architect-notes/2026-12-12-*.md`.

## Addendum (2026-12-13): JavaScript-first is the rule for all three projects

**Decision.** dss, formal-ai and start are all JavaScript-first. Implement and
test in JavaScript/bun first; Rust parity is a later, separate step. Never start
with Rust. If a project is not yet JavaScript-first, make it so (like Formal AI's
doctrine in its `docs/architect-notes/2026-10-06-javascript-first-full-parity.md`).

**Reason / root cause.** An earlier pass misread start's
`scripts/check-feature-parity.mjs` (`validateManifest` inventories every
`js/src/*.js` and, per `parity/features.json` policy, wants evidence in both
languages) as a "start with Rust" requirement. The real JavaScript-first gate
(`scripts/check-javascript-first.mjs`) only enforces that Rust CI is a later
stage behind a green JavaScript stage. Both-language evidence is parity
maintenance that follows JavaScript, not a Rust-first rule.

**Enforcement.** Noted in formal-ai's orchestration architect-note, in
`REQUIREMENTS-TRACKING.md` (D77), and in start's `AGENTS.md` /
`parity/features.json` policy. start's parity gate carries a JavaScript-first
escape hatch (tracked Rust-parity backlog) so JavaScript lands first.

## Addendum (2026-12-13): ES-modules-first + bun-first is critical (D78)

**Decision.** All three projects (dss, formal-ai, start) use **bun-first**,
**JavaScript-first** and **ES-modules-first** for every change: bun as runtime and
package manager, JavaScript as the source of truth, `.mjs` ESM (`import`) as the
module format. We never fall back to `.cjs` / CommonJS (`require`), never use
`node`/`npm` where `bun` works, and never start a change in Rust. CI/CD enforces
this so a change cannot silently degrade to the old stack.

**Enforcement.** bun-first via `scripts/check-package-manager.mjs`; JS-first via
`scripts/check-javascript-first.mjs` (start) and the JavaScript-stage gate; ESM via
lint `sourceType: 'module'` plus a guard rejecting CommonJS `require()` in `.mjs`
and new `.cjs` files. Legacy `.cjs` (fixtures, experiments, Electron examples) are
grandfathered, not a model for new work. Full statement: formal-ai
`REQUIREMENTS-TRACKING.md` **D78**.

## Addendum (2026-12-13): Layer-3 attribution verification of the audit

The audit doctrine is "merged/closed does not mean delivered": a requirement is
delivered only when its real implementation is verified in code, not when its
issue or PR is closed. Re-deriving the five flagged attributions against the
actual git history and source corrected four of them (the fifth was already
right):

- **REQ-043 · #71 (umbrella).** Was attributed to PR #87 alone, but #87 is a
  Links-Notation PR. The umbrella's sub-issues #72–#81 landed across PRs #83,
  #86–#93. Attribution corrected to that set.
- **REQ-048 · #76 (Links Notation).** Was attributed to PR #88 alone, but the
  feature landed across PR #86 (serializer), #87 (default output) and #88
  (config files). Attribution corrected to all three.
- **REQ-050 · #78 (0.27.0 findings).** Attributed to PR #83
  (`fix/0.27-findings`, commit `5834051`) — verified correct, unchanged.
- **REQ-052 · #80 and REQ-053 · #81 (multi-method / interactive uninstall).**
  Were attributed to PR #92 alone, but PR #92 is `feat/79-apt-repair`. The
  consent-based installed-software cleanup (JetBrains Toolbox, Steam, VS Code
  leftovers, pip; `src/rules/installed.js`, consent flags in `src/cli.js`)
  landed in PR #90 (`feat/73-installed-software`), and the apt repo/keyring
  cleanup + registry repair (`src/registries.js`) landed in PR #92. Attribution
  corrected to "PRs #90 and #92". The interactive review flow
  (`readline/promises`, `confirmItem()`, per-item consent or interactive yes in
  `src/clean.js`) is present, so both requirements are genuinely delivered.

Every corrected block keeps `- Status: delivered`; `scripts/check-requirements.mjs`
still reports all 54 delivered. The corrections are attribution honesty only —
no requirement was downgraded, because each was verified present in code.

## Addendum (2026-12-13): natural language mode executes tasks, and the meta-loop

Natural language mode (`$`/`s`) now **executes** tasks, not only describes them:
a configured agent target receives the task with the agentic tool set
(`read_file`, `write_file`, `run_shell_command`), Formal AI plans the tool calls,
the client executes them in the working directory and feeds the results back
until the target stops planning. Every round and executed call is logged
byte-exact.

The development process for the three pull requests (dss #95, formal-ai #1710,
start #291) is the meta-loop, recorded verbatim in formal-ai
`docs/architect-notes/2026-12-13-natural-language-mode-executes-and-the-meta-loop.md`
and summarized in formal-ai `docs/development/meta-loop-development.md`:

1. **`$`/`s` first — for everything**, including the repairs. Reading, editing,
   every shell command and every tool call are natural-language tasks run through
   `$`/`s`; the orchestrator does not use its own tools for the work.
2. **Manual fallback only when `$`/`s` fails**, and the failure is logged, not
   hidden. The fallback is temporary while the gap is fixed.
3. **Always accumulate the dataset, no exception.** Every `$`/`s` run is logged
   byte-exact into `natural-language-data/` and committed into the formal-ai pull
   request. Failed runs are the backlog.
4. **Batches.** Finish the current fixing batch, then take the next; collection
   runs continuously throughout each batch.
5. **Fix order.** Fix the start-command interface first, then fix Formal AI to be
   less gapped compared to the Qwen subagent.
6. **The only goal.** Formal AI fully stabilized and not worse than Qwen on
   coding tasks, across the three pull requests.
