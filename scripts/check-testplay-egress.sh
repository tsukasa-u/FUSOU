#!/usr/bin/env bash
set -euo pipefail

source_directory=packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/testplay-egress
output_directory=$(mktemp -d)
trap 'rm -rf -- "$output_directory"' EXIT

node --check "$source_directory/allowed-egress.mjs"
rustc +1.98.1 --edition 2024 --test "$source_directory/relay-app-net.rs" -o "$output_directory/relay-tests"
"$output_directory/relay-tests"

if [[ ${1-} == --namespace && $# -eq 1 ]]; then
  rustc +1.98.1 --edition 2024 -O "$source_directory/relay-app-net.rs" -o "$output_directory/relay-app-net"
  unshare --map-root-user --net -- bash -c 'ip link set lo up && exec python3 "$@"' egress-test \
    scripts/test-tlsn-egress-namespace.py "$output_directory" "$source_directory/allowed-egress.mjs"
elif [[ $# -ne 0 ]]; then
  printf 'Usage: pnpm tlsn:egress:test [--namespace]\n' >&2
  exit 2
fi
