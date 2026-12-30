# Safe cleanup across host and container boundaries

The umbrella request #134 combines four independent observations from 0.42.0.
The sizes below describe one machine. They do not predict reclaimed space.

## #130 — One activity window

The option parser always supplied one hour, but discovery, native action
selection, cached sizing and removal used the presence of a flag as a second
switch. Changing only the displayed default would leave a destructive
difference. The new switch depends on the effective duration. Flag provenance
still determines whether to inherit a stronger saved window. A saved plan
cannot turn off the default. A zero window requires a deliberate cleanup
option. Commands without a sufficient filter stay blocked. Optional native
tools give way to direct checks of the selected paths.

The saved Homebrew fixture in `tests/issue-122.test.js` planned 73,728 bytes
before the change. Both previews must now plan zero for a new tree and for
a backdated parent containing a new write. Adjacent tests cover writes after
scanning, real removal, aggregated paths and shell timestamps.

## #131 — Temporary workspaces

An explicit home root rightly missed 12 temporary dependency trees totaling
2162.58 MiB. Widening every home search would violate that scope.
[npkill](https://github.com/voidcosmos/npkill) offers interactive dependency
discovery. DSS already has package, foreign-data, tracked-file, repository,
age and process checks across multiple languages. Reuse that scanner with
`--temp-projects`, the existing scan budget and a default depth of 12.
The preset replaces implicit home and workspace roots at every level.
Explicit roots and excludes remain authoritative. No daemon actions or
workspace cleanup rules enter this preset. `tests/issue-48-roots.test.js`
checks nested output, exclusions, shallower overrides and macOS aliasing.

## #132 — macOS attribution

Use exact application paths and reject symlink escapes. Do not infer ownership
from a cache directory name. Keep these rules visible in safe-only recognition
and prohibit nested project deletion. `tests/issue-132.test.js` exercises both
scan modes and the separate media boundary.

| Observation                 | Alternatives and decision                                                                                                                                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code agent SDKs, 285 MiB | Compare siblings within a provider and check current aliases and pin files. A higher version cannot prove that old sessions or extensions have migrated. Keep sole, latest, referenced and older versions.                                                                                                    |
| Notion pending, 93 MiB      | [Electron's updater](https://github.com/electron-userland/electron-builder/blob/master/packages/electron-updater/src/DownloadedUpdateHelper.ts) checks cached metadata and checksums. Neither ZIP age nor filename establishes the installed version or updater intent. Suggest no supersession without both. |
| Tree-sitter packs, 84 MiB   | The [language pack](https://github.com/xberg-io/tree-sitter-language-pack) downloads parsers for offline reuse. Attribute bundles, runtime libraries and locks separately from the CLI cache. Avoid wholesale cache clearing.                                                                                 |
| Music artwork, 49 MiB       | Limit attribution to MusicUIArtworkCache. Keep SubscriptionPlayCache, offline media and library state outside the rule.                                                                                                                                                                                       |

Age and running-application checks add evidence, never authority to delete.

## #133 — Running Desktop containers

The earlier Desktop branch unconditionally disabled writable measurement.
[Docker Desktop](https://docs.docker.com/desktop/settings-and-maintenance/settings/)
uses a Linux VM. Client free RAM and client filesystem paths cannot establish
daemon headroom or layer ownership. Avoid starting a helper, mounting daemon
storage, granting privileges, pruning images or stopping workloads.

Use the existing serialized [Docker diff](https://docs.docker.com/reference/cli/docker/container/diff/)
transport after the VM and cgroup checks. Accept only a wholly added tree,
measure its allocated blocks with hard-link accounting, and check the delta
inside the same running container. A changed directory can still expose
immutable children. Removing them would create [overlay whiteouts](https://docs.docker.com/engine/storage/drivers/overlayfs-driver/).
Keep those trees, bind sources, mount destinations and nested daemon stores
out of the plan. Missing evidence, low memory and oversized responses fail
closed. Limits bound DSS requests and captured output. Docker controls its
own internal memory use. Recheck container and daemon identities before
cleanup. A repeated daemon ends a cycle, while a failed probe or cutoff
leaves a visible coverage limit.

- `tests/issue-113.test.js` covers duplicate sockets, a distinct daemon,
  missing clients, failed shells, denied and malformed responses and depth.
- `tests/issue-133.test.js` checks the VM probe, changed IDs, memory and
  candidate limits, malformed diff, mounts, mixed trees and image-only data.
- `bun run test:dind` requires a disposable Docker installation that permits
  privileged DinD **fixture creation**. The Desktop transport runs against
  three real container levels even on Linux CI. It previews, deletes, measures
  each delta, checks fresh, busy, user, volume and image data, verifies all
  containers are still running and scans again. Linux CI exercises the
  transport but cannot attest to a particular Desktop VM configuration.
