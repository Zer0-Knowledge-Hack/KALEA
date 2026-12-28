#!/usr/bin/env bash
# Safety tests for flows.sh against a fake `stellar` binary. No network and no keys.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

cat >"$tmp/stellar" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_LOG"
[[ ${STUB_FAIL:-} == 1 ]] && exit 1
[[ $* == *'--send=yes'* && $* == *' lock '* ]] && echo '"7"'
exit 0
STUB
chmod +x "$tmp/stellar"

# A syntactically valid address: the prefix and 55 repeated characters.
addr() { printf '%s%s' "$1" "$(printf "$2%.0s" {1..55})"; }
export STELLAR_BIN="$tmp/stellar" STUB_LOG="$tmp/calls.log"
export ESCROW_ID=$(addr C A) MERCHANT_ADDRESS=$(addr G B) END_USER_ADDRESS=$(addr G C)
export ARBITER_ADDRESS=$(addr G D) REWARD_VAULT=$(addr G E) INSURANCE_FUND=$(addr G F)
export MERCHANT_KEY=merchant END_USER_KEY=user ARBITER_KEY=arbiter

amounts='100000000,1500000,100000'
future='2099-01-01T00:00:00.000Z'
ok=(--chain stellar:testnet --amounts "$amounts" --quote-expires "$future")
failed=0

# run <args...>: sets STATUS and OUT and resets the call log.
run() {
  : >"$STUB_LOG"
  OUT=$(bash "$here/flows.sh" "$@" 2>&1)
  STATUS=$?
}
sent() { grep -c -- '--send=yes' "$STUB_LOG"; }
check() {
  if eval "$2"; then echo "ok - $1"; else
    echo "not ok - $1 (status $STATUS): $OUT"
    failed=1
  fi
}
# refused <name> <expected message> <args...>: fails with the message before any CLI call.
refused() {
  local name="$1" message="$2"
  shift 2
  run "$@"
  check "$name" '((STATUS != 0)) && [[ $OUT == *"$message"* ]] && [[ ! -s $STUB_LOG ]]'
}

refused 'requires the chain of the quote' '--chain' --amounts "$amounts" --quote-expires "$future" buy
refused 'refuses a quote of another chain' 'stellar:testnet' \
  --chain solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 --amounts "$amounts" --quote-expires "$future" buy
refused 'refuses an unknown option' 'unknown option' "${ok[@]}" --sned buy
refused 'refuses less than the escrow minimum' 'minimum' \
  --chain stellar:testnet --amounts 9999999,0,0 --quote-expires "$future" buy
refused 'refuses more than the testnet cap' 'cap' \
  --chain stellar:testnet --amounts 10000000001,0,0 --quote-expires "$future" buy
refused 'refuses an expired quote' 'expired' \
  --chain stellar:testnet --amounts "$amounts" --quote-expires 2000-01-01T00:00:00Z buy

run "${ok[@]}" buy
check 'sends nothing without --send' '((STATUS == 0)) && [[ -s $STUB_LOG ]] && (($(sent) == 0))'

STUB_FAIL=1 run "${ok[@]}" --send buy
check 'does not send after a failed simulation' '((STATUS != 0)) && [[ -s $STUB_LOG ]] && (($(sent) == 0))'

run "${ok[@]}" --send buy
check 'sends lock, mark_paid and release after simulating' '((STATUS == 0)) && (($(sent) == 3))'

exit $failed
