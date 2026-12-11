---
'disk-space-saviour': minor
---

Read options from Links Notation configuration files (#76): `-c/--configuration FILE` (.lenv or .lino), cwd `.lenv` and `.lino`, and `DSS_*` environment variables, with CLI flags always winning. Consent flags stay CLI-only so config files cannot enable deletion. `dss options` prints every configurable option with its environment alias and default.
