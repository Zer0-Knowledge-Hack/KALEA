#!/usr/bin/env bash
# Testnet lifecycle flows for kalea-escrow (contracts/stellar/escrow), using the Stellar CLI.
# Usage: flows.sh --chain stellar:testnet --amounts <recipient>,<reward>,<insurance> --quote-expires <iso-time> [--send] <flow...>
# Flows: buy, sell, cancel, expire, dispute-release, dispute-refund, dispute (both dispute flows)
# Without --send, the lock of each flow is simulated and nothing is sent. See README.md.
set -euo pipefail

RPC_URL='https://soroban-testnet.stellar.org'
PASSPHRASE='Test SDF Network ; September 2015'
STELLAR="${STELLAR_BIN:-stellar}"

die() {
  echo "error: $*" >&2
  exit 1
}

# ----- arguments -----

SEND=0
CHAIN=''
AMOUNTS=''
QUOTE_EXPIRES=''
FLOWS=()
while (($#)); do
  case "$1" in
    --send) SEND=1 ;;
    --chain)
      [[ $# -ge 2 && -z $CHAIN ]] || die '--chain needs one value, given once'
      CHAIN="$2"
      shift
      ;;
    --amounts)
      [[ $# -ge 2 && -z $AMOUNTS ]] || die '--amounts needs one value, given once'
      AMOUNTS="$2"
      shift
      ;;
    --quote-expires)
      [[ $# -ge 2 && -z $QUOTE_EXPIRES ]] || die '--quote-expires needs one value, given once'
      QUOTE_EXPIRES="$2"
      shift
      ;;
    buy | sell | cancel | expire | dispute-release | dispute-refund) FLOWS+=("$1") ;;
    dispute) FLOWS+=(dispute-release dispute-refund) ;;
    # A mistyped option must fail, never be ignored.
    *) die "unknown option or flow: $1" ;;
  esac
  shift
done
((${#FLOWS[@]})) || die 'name at least one flow'
# Base units depend on the chain: 6-decimal amounts read as 7-decimal ones would lock a tenth.
[[ $CHAIN == stellar:testnet ]] ||
  die '--chain must be stellar:testnet: take the arguments from an escrow:quote run for that chain'
[[ -n $AMOUNTS && -n $QUOTE_EXPIRES ]] ||
  die '--amounts and --quote-expires are required: take both from one escrow:quote run'

n='(0|[1-9][0-9]{0,11})'
[[ $AMOUNTS =~ ^$n,$n,$n$ ]] ||
  die '--amounts takes three base-unit integers: <recipient>,<reward>,<insurance>'
IFS=, read -r RECIPIENT_AMOUNT REWARD INSURANCE <<<"$AMOUNTS"
# The contract's lock rules (7 decimals): recipient >= 1 USDC, reward <= 3% and insurance <= 0.5% of it.
((RECIPIENT_AMOUNT >= 10000000)) || die 'the escrow minimum is 1 USDC (10000000) to the recipient'
# Guards against a typo in base units; testnet orders are a few USDC.
((RECIPIENT_AMOUNT <= 10000000000)) || die 'above the 1000 USDC testnet cap'
((REWARD * 10000 <= RECIPIENT_AMOUNT * 300)) || die 'reward above 3% of the recipient amount'
((INSURANCE * 10000 <= RECIPIENT_AMOUNT * 50)) || die 'insurance above 0.5% of the recipient amount'

# GNU date (Linux, WSL, Git Bash).
EXPIRY=$(date -u -d "$QUOTE_EXPIRES" +%s 2>/dev/null) ||
  die "--quote-expires: not a date (GNU date is required): $QUOTE_EXPIRES"
check_quote() {
  (($(date -u +%s) < EXPIRY)) ||
    die "the quote expired at $QUOTE_EXPIRES: run escrow:quote again for fresh amounts"
}
check_quote

# ----- addresses and key aliases -----

# require <variable> <pattern> <description>
require() {
  local value="${!1:-}"
  [[ -n $value ]] || die "$1 is not set ($3)"
  # The value is not echoed: it could be a secret pasted by mistake.
  [[ ! $value =~ ^S[A-Z2-7]{55}$ && $value =~ $2 ]] || die "$1 is not $3"
}
account='^G[A-Z2-7]{55}$'
alias_name='^[A-Za-z0-9_-]+$'
require ESCROW_ID '^C[A-Z2-7]{55}$' 'a contract address (C...)'
require MERCHANT_ADDRESS "$account" 'an account address (G...)'
require END_USER_ADDRESS "$account" 'an account address (G...)'
require ARBITER_ADDRESS "$account" 'an account address (G...)'
require REWARD_VAULT '^[GC][A-Z2-7]{55}$' 'an address (G... or C...)'
require INSURANCE_FUND '^[GC][A-Z2-7]{55}$' 'an address (G... or C...)'
require MERCHANT_KEY "$alias_name" 'a Stellar CLI key alias'
require END_USER_KEY "$alias_name" 'a Stellar CLI key alias'
require ARBITER_KEY "$alias_name" 'a Stellar CLI key alias'

# ----- calls -----

# The CLI loads .env files from parent directories, which could change the network or the signer. It runs from
# an empty directory with an empty .env, and the testnet endpoint is passed on every call.
unset STELLAR_RPC_HEADERS STELLAR_SIGN_WITH_KEY STELLAR_SIGN_WITH_LAB STELLAR_SIGN_WITH_LEDGER
WORK_DIR=$(mktemp -d)
trap 'rm -rf -- "$WORK_DIR"' EXIT
cd "$WORK_DIR"
: >.env

# call <yes|no> <key alias> <function> [args...]
call() {
  local send="$1" source="$2"
  shift 2
  "$STELLAR" contract invoke --id "$ESCROW_ID" --source-account "$source" \
    --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" --send="$send" -- "$@"
}

# invoke <key alias> <function> [args...]: simulates, then sends only with --send.
# Prints the result of the sent transaction on stdout; everything else goes to stderr.
invoke() {
  echo "  $2: simulating (signer $1)" >&2
  call no "$@" >&2 || die "$2: simulation failed, not sent"
  if ((SEND)); then
    echo "  $2: sending" >&2
    call yes "$@" || die "$2: send failed; check the account on stellar.expert before retrying"
  else
    echo "  $2: simulated, not sent" >&2
  fi
}

random_hex32() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# lock <depositor address> <depositor key> <recipient address> [payment timeout]
# Sets ORDER_ID. Returns 1 when nothing was sent, so the rest of the flow has no order to act on.
ORDER_ID=''
lock() {
  check_quote
  local params out
  params=$(printf '{"depositor":"%s","recipient":"%s","merchant":"%s","recipient_amount":"%s","reward":"%s","insurance":"%s","payment_timeout":%s,"confirmation_timeout":3600,"external_ref":"%s","arbiter":"%s","reward_vault":"%s","insurance_fund":"%s"}' \
    "$1" "$3" "$MERCHANT_ADDRESS" "$RECIPIENT_AMOUNT" "$REWARD" "$INSURANCE" "${4:-3600}" \
    "$(random_hex32)" "$ARBITER_ADDRESS" "$REWARD_VAULT" "$INSURANCE_FUND")
  # `set -e` does not reach into a command substitution: check its status here.
  out=$(invoke "$2" lock --p "$params") || exit 1
  if ((!SEND)); then
    echo '  later calls need a locked order: not simulated without --send' >&2
    return 1
  fi
  ORDER_ID=${out//\"/}
  [[ $ORDER_ID =~ ^[0-9]+$ ]] || die "lock was sent but returned no order id: $out"
  echo "  order id: $ORDER_ID"
}

# The fiat payer (the recipient) marks the payment as sent: mark_paid <recipient key>
mark_paid() { invoke "$1" mark_paid --id "$ORDER_ID" --evidence "$(random_hex32)"; }

# ----- flows -----

# The merchant sells USDC: the merchant locks, the user sends fiat and marks it, the merchant releases.
flow_buy() {
  lock "$MERCHANT_ADDRESS" "$MERCHANT_KEY" "$END_USER_ADDRESS" || return 0
  mark_paid "$END_USER_KEY"
  invoke "$MERCHANT_KEY" release --id "$ORDER_ID"
}
# The user sells USDC: the user locks, the merchant sends fiat and marks it, the user releases.
flow_sell() {
  lock "$END_USER_ADDRESS" "$END_USER_KEY" "$MERCHANT_ADDRESS" || return 0
  mark_paid "$MERCHANT_KEY"
  invoke "$END_USER_KEY" release --id "$ORDER_ID"
}
# Buy order cancelled by the counterparty before any fiat is sent.
flow_cancel() {
  lock "$MERCHANT_ADDRESS" "$MERCHANT_KEY" "$END_USER_ADDRESS" || return 0
  invoke "$END_USER_KEY" cancel --id "$ORDER_ID" --caller "$END_USER_ADDRESS"
}
# Buy order with the minimum 60 s payment timeout; after it, anyone can return the funds.
flow_expire() {
  lock "$MERCHANT_ADDRESS" "$MERCHANT_KEY" "$END_USER_ADDRESS" 60 || return 0
  echo '  waiting 75 s for the payment deadline...'
  sleep 75
  invoke "$END_USER_KEY" expire --id "$ORDER_ID"
}
# Fiat marked sent, the user disputes, the arbiter releases to the recipient.
flow_dispute_release() {
  lock "$MERCHANT_ADDRESS" "$MERCHANT_KEY" "$END_USER_ADDRESS" || return 0
  mark_paid "$END_USER_KEY"
  invoke "$END_USER_KEY" dispute --id "$ORDER_ID" --caller "$END_USER_ADDRESS"
  invoke "$ARBITER_KEY" resolve --id "$ORDER_ID" --fiat_was_paid true
}
# Fiat marked sent, the merchant disputes, the arbiter refunds the depositor.
flow_dispute_refund() {
  lock "$MERCHANT_ADDRESS" "$MERCHANT_KEY" "$END_USER_ADDRESS" || return 0
  mark_paid "$END_USER_KEY"
  invoke "$MERCHANT_KEY" dispute --id "$ORDER_ID" --caller "$MERCHANT_ADDRESS"
  invoke "$ARBITER_KEY" resolve --id "$ORDER_ID" --fiat_was_paid false
}

# Everything the calls will use, printed before anything is simulated or sent.
cat <<PLAN
network: testnet ($RPC_URL)
escrow: $ESCROW_ID
merchant: $MERCHANT_ADDRESS (key $MERCHANT_KEY)
end user: $END_USER_ADDRESS (key $END_USER_KEY)
arbiter: $ARBITER_ADDRESS (key $ARBITER_KEY)
reward vault: $REWARD_VAULT
insurance fund: $INSURANCE_FUND
flows: ${FLOWS[*]}
amounts per order (7 decimals): recipient $RECIPIENT_AMOUNT, reward $REWARD, insurance $INSURANCE, locked $((RECIPIENT_AMOUNT + REWARD + INSURANCE))
quote expires: $QUOTE_EXPIRES
mode: $( ((SEND)) && echo 'SEND to testnet' || echo 'simulate only, send nothing (add --send to submit)')
PLAN

for flow in "${FLOWS[@]}"; do
  echo "== $flow"
  "flow_${flow//-/_}"
done
