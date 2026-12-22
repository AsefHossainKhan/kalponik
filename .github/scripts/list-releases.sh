#!/usr/bin/env bash
# Write the repo's releases to a file, one JSON object per line, for the
# kalponik-release-*.mjs scripts. Includes drafts when GH_TOKEN may write to
# the repo. Each attempt rewrites the file, so a failed one leaves no partial
# list.
# Usage: list-releases.sh <output file>
set -eu

export OUT="$1"
"$(dirname "$0")/retry.sh" bash -c 'gh api --paginate \
  "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq ".[] | {tag_name, published_at, created_at, body, draft, prerelease}" \
  > "$OUT"'
