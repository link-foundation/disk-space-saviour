---
'disk-space-saviour': minor
---

Reports, audits and usage now print as Links Notation by default (#76):
`dss scan`, `dss clean` and `dss usage` emit the readable `( )` block form
described in docs/links-notation.md, and operational notes (audit-log
location, next-step hints) move to stderr so stdout stays a single
parseable document. `--json` output is unchanged.
