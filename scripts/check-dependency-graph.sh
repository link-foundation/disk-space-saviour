#!/usr/bin/env bash
# A 403 cannot distinguish disabled dependency graph from missing access.
# Pull requests fall back to strict lock audits. Main requires the setting.
# Network errors, malformed results, rate limits and 5xx always fail.
# REQUIRE_DEPENDENCY_GRAPH=1 requires a valid comparison.
# Environment:
#   GITHUB_TOKEN       token with contents: read
#   REPOSITORY         owner/name
#   BASE_SHA, HEAD_SHA the pull request's base and head commits
#   GITHUB_API_URL     defaults to https://api.github.com
#   GITHUB_SERVER_URL  defaults to https://github.com
#   GITHUB_OUTPUT      defaults to stdout
#   DEPENDENCY_GRAPH_VERBOSE=1 traces the request to stderr
set -euo pipefail

: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
: "${REPOSITORY:?REPOSITORY is required (owner/name)}"
: "${BASE_SHA:?BASE_SHA is required}"
: "${HEAD_SHA:?HEAD_SHA is required}"

api_url="${GITHUB_API_URL:-https://api.github.com}"
server_url="${GITHUB_SERVER_URL:-https://github.com}"
output="${GITHUB_OUTPUT:-/dev/stdout}"
verbose="${DEPENDENCY_GRAPH_VERBOSE:-0}"
url="${api_url}/repos/${REPOSITORY}/dependency-graph/compare/${BASE_SHA}...${HEAD_SHA}"
settings_url="${server_url}/${REPOSITORY}/settings/security_analysis"

trace() { [ "${verbose}" = "1" ] && echo "[dependency-graph] $*" >&2 || true; }

trace "GET ${url}"
response="$(curl --silent --show-error --location --retry 3 \
  --header "Authorization: Bearer ${GITHUB_TOKEN}" \
  --header 'Accept: application/vnd.github+json' \
  --header 'X-GitHub-Api-Version: 2022-11-28' \
  --write-out '\n%{http_code}' \
  "${url}")" || response=$'\n000'
status="${response##*$'\n'}"
body="${response%$'\n'*}"
trace "HTTP ${status}"

# An empty comparison is valid. An arbitrary array or several concatenated
# responses must not satisfy the only comparison check on a push.
if [ "${status}" = 200 ] && jq -se '
  length == 1 and (.[0] | type == "array" and all(.[];
    type == "object" and (.change_type == "added" or .change_type == "removed")
    and ([.manifest, .ecosystem, .name, .version] | all(type == "string"))))
' >/dev/null 2>&1 <<<"${body}"; then
  echo "Dependency comparison available for ${REPOSITORY}."
  if [ "${verbose}" = 1 ]; then
    trace "Validated $(jq length <<<"${body}") changes"
  fi
  echo "available=true" >>"${output}"
  exit 0
fi

if [ "${status}" = 403 ] && jq -se '
  length == 1 and (.[0].message | type == "string" and length > 0
    and (test("rate limit"; "i") | not))
' >/dev/null 2>&1 <<<"${body}"; then
  message="Dependency comparison denied (HTTP 403). Enable the dependency graph at ${settings_url} and grant contents:read to the workflow token."
  if [ "${REQUIRE_DEPENDENCY_GRAPH:-0}" = 1 ]; then
    message+=" A repository admin can enable the graph and Dependabot alerts together with gh api --method PUT repos/${REPOSITORY}/vulnerability-alerts. Then re-run failed jobs."
    echo "::error title=Dependency review unavailable::${message}"
    exit 1
  fi
  echo "::notice title=Dependency review fallback::${message} Auditing both locks at high severity."
  echo "available=false" >>"${output}"
  exit 0
fi

# Workflow commands end at the first newline, so flatten the JSON body.
summary="$(tr -s '\r\n\t ' ' ' <<<"${body:0:500}")"
echo "::error title=Dependency graph probe failed::${url} answered HTTP ${status}: ${summary}"
exit 1
