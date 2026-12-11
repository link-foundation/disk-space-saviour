---
'disk-space-saviour': minor
---

Scan and clean Pixi and Homebrew: the rattler download cache and Homebrew
caches/logs are safe-tier, while `~/.pixi` and the Homebrew prefix are
moderate-tier behind `--remove-pixi` / `--remove-homebrew`, held while the
manager runs, with an up-front check for root-owned prefixes. `--clean-shell-config`
removes the pixi/brew PATH and shellenv lines from shell config files with a
backup of each file, previews the exact lines in a dry run, and records the
backups in the audit.
