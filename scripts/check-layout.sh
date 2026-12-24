#!/usr/bin/env bash
# Usage: check-layout.sh
# Fails when a tracked file sits outside the layout of ADR 0001 (section 2):
# on-chain code lives in contracts/<network>/ and nowhere else.
set -uo pipefail

# contracts/README.md is the only file allowed directly under contracts/.
bad=$(git ls-files -- 'programs' 'contracts' | grep -vE '^contracts/(README\.md$|stellar/|solana/)' || true)

if [ -n "$bad" ]; then
  echo "These files are outside contracts/<network>/ (ADR 0001, section 2):" >&2
  echo "$bad" | head -20 >&2
  echo "Put Soroban code in contracts/stellar/ and Solana code in contracts/solana/." >&2
  exit 1
fi
echo "layout ok"
