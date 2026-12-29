#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Build the Android APK locally (requires JDK 17 + Android SDK 34).
#
#   ./scripts/build-apk.sh            # debug-signed APK → out/lulua-almahrah.apk
#   ./scripts/build-apk.sh release    # release build (needs a signing keystore)
#
# Equivalent CI step: see .github/workflows/android.yml (runs on GitHub).
# ---------------------------------------------------------------------------
set -euo pipefail

cd "$(dirname "$0")/.."

VARIANT="${1:-debug}"
echo "▸ 1/4 بناء تطبيق الويب…"
npm run build

echo "▸ 2/4 مزامنة Capacitor (dist → android)…"
npx cap sync android

echo "▸ 3/4 بناء APK ($VARIANT)…"
cd android
chmod +x gradlew
if [ "$VARIANT" = "release" ]; then
  # app/build.gradle signs release with the debug keystore so the APK installs
  # on any device; pass -PstoreFile/-PkeyAlias-style overrides via a release
  # keystore (README §4) before publishing to Google Play.
  ./gradlew assembleRelease --no-daemon
  APK="app/build/outputs/apk/release/app-release.apk"
else
  ./gradlew assembleDebug --no-daemon
  APK="app/build/outputs/apk/debug/app-debug.apk"
fi
cd ..

echo "▸ 4/4 نسخ الناتج…"
mkdir -p out
cp "android/$APK" out/lulua-almahrah.apk
ls -lh out/lulua-almahrah.apk
echo "✓ جاهز: out/lulua-almahrah.apk"
