---
'disk-space-saviour': minor
---

Add the requirements audit: `docs/REQUIREMENTS.md` records every
requirement discovered across the repository history (issues #1-#82)
with its honest delivery status, and `scripts/check-requirements.mjs`
is a CI gate that fails the build when any requirement is anything
other than `delivered`, or when the audited set is incomplete. A
planned, deferred, or dropped requirement now turns CI red until it is
delivered. `bun scripts/check-requirements.mjs --list` prints the
id/issue/status table.
