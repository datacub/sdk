#!/usr/bin/env bash
# Run in example/: the integration test on an iPhone simulator. GitHub's macOS runners sometimes hang
# installing the app on the simulator, before any test runs; that hang (and only that) is retried
# once on a freshly erased simulator. A failing test fails at once.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
for try in 1 2; do
  id="$("$here/simulator.sh")"
  perl -e 'alarm shift; exec @ARGV' 900 flutter test integration_test -d "$id"
  code=$?
  [ "$code" -ne 142 ] && exit "$code"
  echo "simulator hung (try $try), erasing it" >&2
  pkill -f simctl || true
  xcrun simctl shutdown "$id" || true
  xcrun simctl erase "$id" || true
done
exit 1
