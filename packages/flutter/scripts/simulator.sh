#!/usr/bin/env bash
# Boots the first available iPhone simulator and prints its id.
set -euo pipefail
id="$(xcrun simctl list devices available -j | jq -r '[.devices[][] | select(.name | startswith("iPhone"))][0].udid')"
xcrun simctl boot "$id" >/dev/null 2>&1 || true
xcrun simctl bootstatus "$id" -b >/dev/null
echo "$id"
