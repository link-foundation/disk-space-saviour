---
'disk-space-saviour': minor
---

Size the background worker pool to the physical core count (#75). Scan,
measure and file-stat phases no longer use fixed limits: the pool defaults
to real CPU cores (hyper-threaded siblings counted once), `--jobs`/`--workers`
overrides it and `--jobs 1` forces serial work. `dss usage` walks run inside
the same pool. The effective worker count appears in the report `jobs` field
and the TIMINGS section.
