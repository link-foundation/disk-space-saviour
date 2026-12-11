---
'disk-space-saviour': minor
---

Add a Links Notation serializer for reports (#76): `reportToLino` renders
any JSON-safe report as Links Notation `( )` blocks -- the readable form
used across the Associative Tech Stack -- and `reportFromLino` parses it
back, with round-trip tests covering escaping and deep nesting. `--json`
output is unchanged; the default-output switch follows in a later change.
See docs/links-notation.md for the grammar.
