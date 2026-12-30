#!/usr/bin/env bash
# No host mounts or cleanup actions. Only the disposable control runs brew.
set -euo pipefail
report=$(mktemp)
id=
trap 'rm -f "$report"; if [[ -n "$id" ]]; then docker rm -f "$id" >/dev/null; fi' EXIT
image=ghcr.io/homebrew/brew:latest
docker pull -q "$image"
id=$(docker run -d --memory 1g --pids-limit 128 -e HOMEBREW_NO_ANALYTICS=1 \
  -e HOMEBREW_CACHE=/home/linuxbrew/.cache/Homebrew \
  --entrypoint /bin/sh "$image" -c 'exec sleep 600')
docker exec "$id" sh -c 'command -v brew && rm -rf "$HOMEBREW_CACHE"'
sample() {
  echo "Homebrew measurement $1"
  docker exec "$id" sh -c '
    if test -e "$HOMEBREW_CACHE"; then du -sk "$HOMEBREW_CACHE"; else echo "cache absent"; fi
    awk "NR>2 {rx+=\$2; tx+=\$10} END {print \"network bytes rx tx\",rx,tx}" /proc/net/dev'
  docker inspect --size --format 'writable layer bytes {{.SizeRw}}' "$id"
  docker diff "$id" | awk '/Homebrew/ {n++} END {print "changed paths",NR,"Homebrew",n+0}'
}
sample initial
sleep 3
sample idle
docker exec "$id" sh -c 'test ! -e "$HOMEBREW_CACHE"'
bun bin/dss.js docker scan --container "$id" --recursive --scanner system --fresh --json > "$report"
sample scan
grep -q 'Homebrew cleanup estimate unavailable' "$report"
docker exec "$id" sh -c 'test ! -e "$HOMEBREW_CACHE"'
docker exec "$id" brew --prefix >/dev/null
sample prefix
docker exec "$id" brew cleanup --dry-run >/dev/null || echo "Homebrew dry run failed with $?"
sample dry-run
