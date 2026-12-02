# Mobile builds

StoryQuest ships as a Capacitor Android shell around the verified production web app.
The Android project lives in `android/` and is generated from `capacitor.config.ts`.

## What the packaged app loads

`capacitor.config.ts` sets `server.url` to the production origin
(`https://story-game-ck6.pages.dev`). Loading the deployed app instead of a cold asset
bundle keeps the APK identical to the verified web release: same-origin `/api/trpc`
calls, the same Supabase session handling, and the same `/api/ws/room/:code` realtime
channel that the browser uses. There is no second backend, no mock data source, and no
API URL to keep in sync.

The APK bundles `dist/public` as assets as well, so the shell can render immediately
before the network answers. Only the public Supabase anon key that the web client
already ships is used; the service-role key and Worker secrets never enter the APK.

## Packages and variants

One code base, two product flavors (`android/app/build.gradle`):

| Variant | Package ID | Launcher label | Version |
| --- | --- | --- | --- |
| Player | `com.storyquest.educationalpuzzle` | StoryQuest | 1.1.0 (code 2) |
| Admin | `com.storyquest.educationalpuzzle.admin` | StoryQuest Admin | 1.1.0-admin (code 2) |

They are independently installable (different package IDs). Admin capability is **not**
decided by the APK: the Worker enforces `super_admin` / `content_admin` roles server side,
so the admin build is only a distinct identity and label for workspace users. No
privileged secret is embedded in either variant.

## Local build

Requires **JDK 21** (`@capacitor/android` 7 compiles with Java 21 source/target; JDK 17 fails with
`invalid source release: 21`) and the Android SDK with `platforms;android-35` and
`build-tools;35.0.0` (`ANDROID_HOME` set).

```bash
pnpm install --frozen-lockfile
pnpm build:static          # writes dist/public
npx cap sync android       # copies assets + capacitor.config.json
cd android
./gradlew assemblePlayerDebug assembleAdminDebug
```

Outputs:

- `android/app/build/outputs/apk/player/debug/app-player-debug.apk`
- `android/app/build/outputs/apk/admin/debug/app-admin-debug.apk`

Release variants replace `Debug` with `Release`.

## CI workflow

`.github/workflows/mobile.yml` runs on pushes to `main`/`security/**`, on pull requests
and manually. It sets up JDK 21, installs the pinned Android SDK packages with `sdkmanager`, and installs
with the repository package manager, builds the web bundle, syncs Capacitor, assembles **both** flavors, verifies each
APK is non-empty, checks the packaged `applicationId` with `aapt2`, writes
`SHA256SUMS.txt`, and uploads `storyquest-apks-<sha>`.

A missing `android/` project or a failing APK build turns the workflow **red** — it is
never skipped green, because the APKs are release deliverables.

Manual run with publishing:

```text
Actions → Mobile build readiness → Run workflow
  build_release:   true  (requires the signing secrets below)
  publish_release: true  (creates v1.1.0-test.<run> pre-release with both APKs)
```

`worker/mobileWorkflow.test.ts` guards the pipeline: it fails if the flavors, package
IDs, production origin, artifact upload or release step disappear.

## Signing

No Android signing identity existed in the repository before this project had an
`android/` folder: there is no keystore, no `ANDROID_KEYSTORE_BASE64`, and no previously
published APK, so nothing is installed that an update would have to match.

Until an owner-controlled keystore is added, CI produces **debug-signed** builds. They
install on a device, but they cannot be updated in place with a release signed by a
different key.

To adopt a production signing identity, add these encrypted repository secrets and run
the workflow with `build_release: true`:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

The keystore is decoded only for the duration of the job and deleted afterwards. Never
commit a keystore, `keystore.properties`, or a password. Because a new key is a *new
signing identity*, changing it later means users must uninstall the old app before
installing the new one.

## Release process

1. Merge to `main`; CI plus the mobile workflow must pass.
2. Dispatch **Mobile build readiness** with `publish_release: true`
   (`build_release: true` once signing secrets exist).
3. The run creates a pre-release tagged `v1.1.0-test.<run-number>` carrying
   `StoryQuest-Player.apk`, `StoryQuest-Admin.apk` and `SHA256SUMS.txt`.
4. Download from the release page, or from the run's `storyquest-apks-<sha>` artifact.
5. Verify with `sha256sum -c SHA256SUMS.txt`.

## Latest build (real artifacts)

Built by the mobile workflow from `main` (`0bb35d05488c8d82a38330c4efd486aa4646b75f`), run
[46972420564](https://github.com/michaelwagdy4-lang/Story-game/actions/runs/46972420564):

- Release: [v1.1.0-test.42](https://github.com/michaelwagdy4-lang/Story-game/releases/tag/v1.1.0-test.42)
- Player: `com.storyquest.educationalpuzzle` 1.1.0 (2) — 4 389 339 bytes
  - `3f8d3d49efbc925f8562c4ecfadbbfa230698c61bdf9d056ea5203c49f05dc09`
- Admin: `com.storyquest.educationalpuzzle.admin` 1.1.0-admin (2) — 4 389 344 bytes
  - `6e6ea0fd12bc235f38dee8e40a41d03d28d5858c8f02dc7eb66e84e5b179344a`
- Run artifact: `storyquest-apks-0bb35d05488c8d82a38330c4efd486aa4646b75f`

The published files were downloaded again and re-checked with `aapt2 dump badging`: the
package names and versions above are what the attached APKs actually contain, and their
SHA-256 digests match `SHA256SUMS.txt`.

## Testing status

The APKs are compiled, package-verified and checksum-verified in CI. They have **not**
been installed on a physical device or emulator: no Android runtime is available in the
build environment. Installation, login, RTL layout, back navigation and multiplayer on a
real device are still unverified and must be confirmed before a store release.
