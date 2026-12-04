#!/usr/bin/env bash
set -euo pipefail
# Separate locks; observer and maintenance may run concurrently. SQLite atomic
# transactions also protect state revisions, but do not bypass these locks.
if [ "$#" -lt 3 ]; then echo "usage: bash scripts/category5-wallet-hot.sh seed DIRECTORY INDEX ROOT | run|maintain|status DIRECTORY ROOT [SECONDS]" >&2; exit 2; fi
cd "$(dirname "$0")/.."
CMD=$1
if [ "$CMD" = seed ]; then
  ROOT=$(realpath -m -- "$4")
  exec flock -n -- "$ROOT.seed.lock" ./target/release/meme-wallet-hot "$@"
elif [ "$CMD" = run ] || [ "$CMD" = maintain ]; then
  ROOT=$(realpath -- "$3")
  exec flock -n -- "$ROOT/$CMD.lock" ./target/release/meme-wallet-hot "$@"
else
  exec ./target/release/meme-wallet-hot "$@"
fi
