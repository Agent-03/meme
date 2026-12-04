#!/usr/bin/env bash
set -euo pipefail
# The OS releases this exclusive lock even after SIGKILL. Do not bypass it.
if [ "$#" -lt 4 ]; then echo "usage: bash scripts/category5-wallet-service.sh run|audit DIRECTORY INDEX ROOT [options]" >&2; exit 2; fi
ROOT=$(realpath -m -- "$4")
exec flock -n -- "$ROOT.lock" node --max-old-space-size="${CATEGORY5_HEAP_MB:-4096}" "$(dirname "$0")/category5-wallet-service.mjs" "$@"
