# Updating from OpenGym upstream

OpenGym Refined is based on [DuarteSantos8/openGym](https://github.com/DuarteSantos8/openGym).
Keep Refined product adaptations and Android packaging reviewable instead of rewriting history.

```sh
git remote add upstream https://github.com/DuarteSantos8/openGym.git
git fetch upstream
git switch main
git pull --ff-only origin main
git switch -c review/upstream-update
git merge --no-commit upstream/main
```

Review the exact diff and conflict resolutions before committing. Keep the Refined
[Android APK build](.github/workflows/android-refined.yml) and [Linux checks](.github/workflows/refined-checks.yml).
Don't re-enable inherited upstream publish, iOS, Wear/Garmin, mirror, or site workflows during
the merge. Keep the Refined application ID, dedicated signer, and
monotonic Android version code. Preserve upstream authorship, AGPL source terms, and license
notices. Do not import Gym Visual stills or animations, private data, credentials, or test evidence
into the public repository. Run the relevant combined-source tests and Android build before a PR;
if stopping, use `git merge --abort` on the review branch rather than hard-resetting shared history.
