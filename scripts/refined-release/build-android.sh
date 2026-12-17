#!/bin/bash
set -euo pipefail
export TZ=UTC CI=1
node -e 'if(process.version!=="v26.15.0"||Intl.NumberFormat("de-DE").format(1234.5)!=="1.234,5"||new TextDecoder("shift_jis").encoding!=="shift_jis")process.exit(1);console.log(process.version,process.versions.icu)'
# The non-commercial fork keeps only the unchanged 180 px catalogue and its notice.
test -s catalogue/media/still/0025.webp && test -s catalogue/media/clip/0025.mp4
node scripts/catalogue/check-media.mjs
cd frontend
npm ci --ignore-scripts --no-audit --no-fund
VITE_UPDATE_REPO=elmakus/OpenGym-Refined npm run build:mobile
cd android
./gradlew --no-daemon --max-workers=3 :app:testSideloadReleaseUnitTest :app:assembleSideloadRelease
mkdir -p ../../artifact
apk=app/build/outputs/apk/sideload/release/app-sideload-release-unsigned.apk
test -s "$apk"
unzip -Z1 "$apk" > "$RUNNER_TEMP/refined-apk-entry-list.txt"
if grep -Ei '[.](jks|keystore|p12)$' "$RUNNER_TEMP/refined-apk-entry-list.txt"; then
  echo 'Signing material in APK' >&2; exit 1
fi
for entry in assets/public/exercise-media/NOTICE.md assets/public/exercise-media/still/0025.webp assets/public/exercise-media/clip/0025.mp4 lib/arm64-v8a/libbarhopper_v3.so; do
  grep -Fqx "$entry" "$RUNNER_TEMP/refined-apk-entry-list.txt"
done
cmp <(unzip -p "$apk" assets/public/exercise-media/clip/0025.mp4) ../../catalogue/media/clip/0025.mp4
cmp <(unzip -p "$apk" assets/public/exercise-media/still/0025.webp) ../../catalogue/media/still/0025.webp
cp "$apk" ../../artifact/unsigned.apk
