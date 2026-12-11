---
'disk-space-saviour': minor
---

Report a VS Code extension tree left behind when VS Code is not installed as a
moderate-tier leftover (`--remove-vscode-extensions`, with a deletion-time
recheck), skip the full re-scan when an intact `--report`/`--from` JSON is
provided while still revalidating edited reports, and stop unreadable root
processes such as `systemd` from blocking user-owned caches.
