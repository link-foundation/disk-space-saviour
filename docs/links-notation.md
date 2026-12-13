# Links Notation

dss reports are plain JSON-safe objects, but the human-readable default is
[Links Notation](https://github.com/link-assistant/formal-ai/blob/main/docs/associative-tech-stack.md):
the portable text form of the Associative Tech Stack, in which a report reads
as a links network you can inspect line by line.

`--json` remains the machine format and its output is unchanged; Links
Notation is additive and round-trips exactly (see the serializer below).

## Grammar

The `( )` block form used by dss, matching the convention across the
Associative Tech Stack repositories:

```lino
(
  schema "disk-space-saviour/report/1"
  host (
    env "local"
    label "konard@thinkpad"
  )
  items (
    (
      rule "pip-cache"
      tier "safe"
      bytes 3963617280
      path "/home/user/.cache/pip"
    )
  )
)
```

- One `( )` construct represents both objects and arrays, at every level
  including the root; there is no root identifier line.
- Object members are `key value` lines; array items are bare values, one
  per line. A `( )` block whose lines are `key value` pairs is an object;
  one whose lines are bare values is an array.
- Every nesting level indents by two spaces.
- Strings are double-quoted: `"text"`. A string containing double quotes is
  single-quoted (`'say "hi"'`); one containing both uses triple quotes
  (`"""has " and '"""`). Embedded newlines and backslashes are kept
  verbatim.
- Numbers, `true`, `false` and `null` are written bare.
- An empty array is `()`; an empty object is `( )` across two lines.
- There are no `-:` array markers and no definite terms; reports carry
  their own `schema` field instead of a root identifier.

## Reading and writing

`src/lino.js` wraps `lino-objects-codec`:

```js
import { reportFromLino, reportToLino } from './src/lino.js';

const text = reportToLino(report); // Links Notation
const back = reportFromLino(text); // plain object again
```

`reportToLino` accepts any JSON-safe object or array; values are normalised
with JSON semantics first, so `undefined`-valued keys are dropped exactly as
`--json` drops them. `reportFromLino` returns the object; numbers, booleans
and `null` keep their JSON types. Round-trip tests, including escaping and
deep nesting, live in `tests/issue-76-links-notation.test.js`.

## Format switching

Links Notation is the default human-readable output for `dss scan`,
`dss clean` and `dss usage` (#76). `--json` remains available and unchanged
for existing schemas; the JSON schema (`REPORT_SCHEMA`) is untouched.
Terminal diagnostics go to stderr, including skipped scan coverage, blocking
reasons when every reclaimable tier is zero, and the cleanup dry-run preview.
Stdout still parses as a single Links Notation document.

## Gaps (#74)

`dss gaps` (or `dss usage --gaps`) reports disk usage that no rule
recognises: tree nodes with no rule, nothing freeable and nothing blocked
above `--gap-min-size` (default `100M`). A mostly-covered directory is
descended into, so gaps inside it are found; a directory inside another gap
is never reported twice. Each gap is classified by path markers into
`installed-software`, `user-data`, `system` or `unknown`.

Output is a Links Notation document (JSON with `--json`) with the stable
machine schema `disk-space-saviour/gaps/1`: totals by kind, roots, and the
gaps themselves with `path`, `bytes`, `kind` and `marker`.

`--create-issue` is opt-in: nothing is posted without it. The issue body is
redacted (home becomes `~`, user and host names become `<user>`/`<host>` as
whole path segments), titled after the largest gap, and deduplicated against
existing issues carrying the same signature. `--dry-run` previews the filing
without posting. When `gh` is absent the report is printed with the issue
text so it can be filed by hand. `create-issue` is CLI-only and cannot be
enabled from config files.

## Configuration

dss reads options from Links Notation files (#76), so configuration uses the
same grammar as reports:

```lino
(
  tier "moderate"
  min-size "512M"
  scanner (
    "global"
    "projects"
  )
)
```

- `.lino` in the working directory is read first; `--configuration FILE`
  overrides it. Keys are normalised to kebab-case (`minSize`, `min_size`
  and `min-size` all work). Unknown keys are ignored. Booleans must be real
  booleans; list options accept a string or a list of strings. A malformed
  or missing file exits with code 2 and a usage hint.
- `.lenv` in the working directory holds flat `KEY: value` lines
  (`DSS_TIER: moderate`), with `#` comments; the `DSS_` prefix is optional.
- Precedence, highest first: CLI flags, `DSS_*` environment, the
  `--configuration` file, cwd `.lenv`, cwd `.lino`, defaults.
- Consent flags (`--yes`, `--remove-*`, goals, session flags) are never
  configurable: config files cannot enable deletion.
- `dss options` prints every configurable option with its environment
  variable and default, in Links Notation (or JSON with `--json`).

Note: a `( )` block on one line is an array, not an object — config blocks
must put each `key value` pair on its own line, as `reportToLino` writes.
