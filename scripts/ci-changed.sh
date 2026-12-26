#!/usr/bin/env bash
# Usage: ci-changed.sh <code|contracts> <base-sha> <head-sha>
# Prints "true" when the change needs that suite. Any doubt prints "true", so a
# required check never passes by skipping its work by mistake.
set -uo pipefail

if ! files=$(git diff --name-only "$2...$3" 2>/dev/null) || [ -z "$files" ]; then
  echo true
  exit 0
fi

case "$1" in
  contracts)
    # The escrow test vectors are compiled into the contract tests.
    pattern='^(contracts/|docs/escrow-test-vectors\.json$|\.github/workflows/ci\.yml$|scripts/ci-changed\.sh$)'
    grep -qE "$pattern" <<<"$files" && echo true || echo false
    ;;
  code)
    # Paths the Node suite does not depend on.
    ignored='^(docs/|contracts/|[^/]+\.md$|\.github/)'
    always='^\.github/workflows/ci\.yml$'
    if grep -qE "$always" <<<"$files" || grep -qvE "$ignored" <<<"$files"; then
      echo true
    else
      echo false
    fi
    ;;
  *)
    echo true
    ;;
esac
