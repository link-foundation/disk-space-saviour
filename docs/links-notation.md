# Links Notation

dss reports are plain JSON-safe objects, but the human-readable default is
[Links Notation](https://github.com/link-assistant/formal-ai/blob/main/docs/associative-tech-stack.md):
the portable text form of the Associative Tech Stack, in which a report reads
as a links network you can inspect line by line.

`--json` remains the machine format and its output is unchanged; Links
Notation is additive and round-trips exactly (see the serializer below).

## Grammar

The nested indented form used by dss:

```lino
report:
  schema disk-space-saviour/report/1
  host:
    env local
    label konard@thinkpad
  items:
    -:
      rule pip-cache
      tier safe
      bytes 3963617280
      path /home/user/.cache/pip
```

- The first line is the root identifier followed by `:`.
- Every nesting level indents by two spaces.
- `key value` lines carry scalars: numbers, `true`/`false`, and unquoted
  strings.
- A `key:` line with nothing after it opens a nested object; the object's
  children are the following, more-indented lines.
- Array entries use the `-:` marker; an empty array is `()`.
- Strings that could be misread — containing colons, spaces, quotes, `#`,
  newlines, or leading/trailing whitespace — are single-quoted, e.g.
  `createdAt '2026-12-11T14:28:05.123Z'`. Quoted strings keep embedded
  newlines and backslashes verbatim.
- Keys with special characters are quoted too: `'#comment' value`.

## Reading and writing

`src/lino.js` wraps `lino-objects-codec`:

```js
import { reportFromLino, reportToLino } from './src/lino.js';

const text = reportToLino(report); // nested indented Links Notation
const back = reportFromLino(text); // plain object again
```

`reportToLino(report, { id })` accepts any JSON-safe object (the root
identifier defaults to `report`); values are normalised with JSON semantics
first, so `undefined`-valued keys are dropped exactly as `--json` drops
them. `reportFromLino` discards the root identifier and returns the object;
numbers, booleans and `null` keep their JSON types. Round-trip tests,
including escaping and deep nesting, live in
`tests/issue-76-links-notation.test.js`.

## Format switching

`--json` remains available and unchanged for existing schemas; the JSON
schema (`REPORT_SCHEMA`) is untouched. Making Links Notation the default
human-readable output for `dss scan`, `dss clean` and `dss usage` lands in
the follow-up change tracked by #76, together with the changeset that
announces it.
