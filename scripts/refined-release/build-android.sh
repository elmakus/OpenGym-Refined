#!/bin/bash
set -euo pipefail
export TZ=UTC CI=1
node -e 'if(process.version!=="v26.15.0"||Intl.NumberFormat("de-DE").format(1234.5)!=="1.234,5"||new TextDecoder("shift_jis").encoding!=="shift_jis")process.exit(1);console.log(process.version,process.versions.icu)'
test ! -e catalogue/media/still && test ! -e catalogue/media/clip
cd frontend
npm ci --ignore-scripts --no-audit --no-fund
VITE_MOBILE=1 npm run build
node scripts/check-season-clock.mjs dist
mkdir -p dist/exercise-media
cp ../catalogue/media/NOTICE.md dist/exercise-media/NOTICE.md
npx --no-install cap sync android
node --input-type=module -e '
import { checkMobileBundle } from "./scripts/check-mobile-bundle.mjs";
const problems=checkMobileBundle(process.cwd());
if(problems.length) throw new Error(problems.join("\n"));
'
cd android
./gradlew --no-daemon --max-workers=3 :app:testFdroidReleaseUnitTest :app:assembleFdroidRelease
mkdir -p ../../artifact
apk=app/build/outputs/apk/fdroid/release/app-fdroid-release-unsigned.apk
test -s "$apk"
unzip -Z1 "$apk" > "$RUNNER_TEMP/refined-apk-entry-list.txt"
if grep -Ei '(^|/)exercise-media/(clip|still)/|[.](jks|keystore|p12)$' "$RUNNER_TEMP/refined-apk-entry-list.txt"; then
  echo 'Forbidden media or signing material in APK' >&2; exit 1
fi
cp "$apk" ../../artifact/unsigned.apk
