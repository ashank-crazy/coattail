#!/usr/bin/env bash
# Verifies every deployed contract on Sourcify, from deployments/testnet.json. Needs forge and jq; no API key.
#   npm run verify
set -uo pipefail
cd "$(dirname "$0")/.."
D="${DEPLOY_FILE:-deployments/testnet.json}"
j() { jq -r "$1" "$D"; }

DEPLOYER=$(grep '^DEPLOYER_ADDR=' .env | cut -d= -f2)
RC=$(j .reactive)
fail=0

v() { # chain address contract-path:name abi-encoded-args
  local chain=$1 addr=$2 contract=$3 args=${4:-}
  printf '%-8s %-44s %-40s ' "$chain" "$addr" "${contract##*:}"
  local out match=""
  match=$(status "$chain" "$addr")
  if [ -z "$match" ]; then
    out=$(forge verify-contract --verifier sourcify --chain "$chain" ${args:+--constructor-args "$args"} "$addr" "$contract" 2>&1)
    # Sourcify verifies in a background job: wait for the contract to show up as matched.
    for _ in $(seq 1 30); do match=$(status "$chain" "$addr"); [ -n "$match" ] && break; sleep 3; done
  fi
  if [ -n "$match" ]; then echo "$match"; else echo "FAILED"; echo "${out:-}" | tail -5; fail=1; fi
}

status() { # prints exact_match / match once Sourcify has the contract, nothing before
  curl -s "https://sourcify.dev/server/v2/contract/$1/$2" | jq -r '.match // empty' 2>/dev/null
}

# origin chain, Base Sepolia's Uniswap v3 factory, and the v3 pool init code hash (see scripts/lib.ts)
v 5318007 "$RC" src/CoattailReactive.sol:CoattailReactive \
  "$(cast abi-encode 'c(uint256,address,bytes32)' 84532 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24 0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54)"

for chain in 84532 1301; do
  key=$([ $chain = 84532 ] && echo base || echo unichain)
  if [ $chain = 84532 ]; then PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585; ROUTER=0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4
  else PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1; ROUTER=0xd1AAE39293221B77B0C71fBD6dCb7Ea29Bb5B166; fi
  USDC=$(j .$key.tokens.usdc); WETH=$(j .$key.tokens.weth); MEME=$(j .$key.tokens.meme)
  v $chain "$USDC" src/mocks/TestToken.sol:TestToken "$(cast abi-encode 'c(string,string,uint8)' 'Coattail USD' cUSDC 6)"
  v $chain "$WETH" src/mocks/TestToken.sol:TestToken "$(cast abi-encode 'c(string,string,uint8)' 'Coattail WETH' cWETH 18)"
  v $chain "$MEME" src/mocks/TestToken.sol:TestToken "$(cast abi-encode 'c(string,string,uint8)' 'Coattail MEME' cMEME 18)"
  v $chain "$(j .$key.hub)" src/CoattailHub.sol:CoattailHub "$(cast abi-encode 'c(address,address,address)' $PROXY $RC $ROUTER)"
  v $chain "$(j .$key.vault)" src/CoattailVault.sol:CoattailVault \
    "$(cast abi-encode 'c(address,address,address,address,uint16,uint16,address[])' $PROXY $RC $DEPLOYER $ROUTER 100 10000 "[$USDC,$WETH,$MEME]")"
  if [ $chain = 84532 ]; then
    v $chain "$(j .base.probe)" src/CoattailProbe.sol:CoattailProbe "$(cast abi-encode 'c(address,address)' $PROXY $RC)"
    FAKE=$(j '.fakeVenue // empty') # the leader's attack contract from `npm run trade -- fake`
    [ -n "$FAKE" ] && v $chain "$FAKE" src/mocks/FakeVenue.sol:FakeVenue
  fi
done
exit $fail
