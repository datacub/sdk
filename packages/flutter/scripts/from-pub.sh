#!/usr/bin/env bash
# Run in example/: swaps the local datacub for version $FROM_PUB from pub.dev and checks it resolved there.
set -euo pipefail
flutter pub remove datacub
flutter pub add "datacub:$FROM_PUB"
grep -A8 '^  datacub:' pubspec.lock | grep -q 'source: hosted' || { echo "datacub did not come from pub.dev" >&2; exit 1; }
grep -A8 '^  datacub:' pubspec.lock | grep -q "version: \"$FROM_PUB\"" || { echo "datacub is not $FROM_PUB" >&2; exit 1; }
echo "datacub $FROM_PUB from pub.dev"
