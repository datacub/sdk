#!/usr/bin/env bash
# Builds a brand-new app, made by the Flutter on PATH, with datacub added the way a customer adds it.
# Catches Gradle, Android Gradle Plugin, CocoaPods and Swift Package Manager breakage across versions.
# Usage: scripts/new-app.sh apk|ios. With FROM_PUB=<version>, datacub comes from pub.dev, not this checkout.
set -euo pipefail
pkg="$(cd "$(dirname "$0")/.." && pwd)"
dir="$(mktemp -d)"
cd "$dir"
flutter create --org com.example --platforms android,ios new_app >/dev/null
cd new_app
if [ -n "${FROM_PUB:-}" ]; then flutter pub add "datacub:$FROM_PUB"; else flutter pub add datacub --path "$pkg"; fi
cat > lib/main.dart <<'DART'
import 'package:datacub/datacub.dart';
import 'package:flutter/widgets.dart';

void main() {
  Datacub.init('abcd1234');
  Datacub.track('app_opened', {'source': 'push'});
  runApp(Directionality(
    textDirection: TextDirection.ltr,
    child: Navigator(
      observers: [DatacubObserver()],
      onGenerateRoute: (s) => PageRouteBuilder(settings: s, pageBuilder: (_, __, ___) => const SizedBox()),
    ),
  ));
}
DART
rm -rf test
case "$1" in
  apk) flutter build apk --release ;;
  ios) flutter build ios --simulator --debug ;;
  *) echo "apk or ios" >&2; exit 2 ;;
esac
