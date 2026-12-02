# Mobile build readiness

The current checkout is a responsive React/Vite web application. At the time of this document's creation it does not contain a Capacitor `android/` Gradle project or an `ios/` Xcode project. Consequently, no APK, AAB, or iOS application artifact has been produced or claimed as release-ready.

## Android

The GitHub Actions workflow in `.github/workflows/mobile.yml` detects an Android Gradle project. When `android/gradlew` and `android/settings.gradle*` exist, it builds a debug APK on pushes and pull requests. A manually dispatched release build can additionally build an APK and AAB, but only when these protected GitHub secrets are configured:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

The keystore is materialized only for the job and removed afterward. It must never be committed to Git. A successful debug build is not Google Play readiness; release signing, device testing, privacy declarations, store metadata, and Play Console validation are still required.

Before adding Capacitor, the deployed API origin, Supabase authentication/deep-link callbacks, and the room WebSocket transport must be defined and tested for a packaged app. A WebView asset origin alone is not a valid backend configuration.

## iOS

The workflow detects an Xcode project and runs a simulator build on macOS with signing disabled. No App Store artifact is produced by that simulator check. Apple Developer certificates, provisioning profiles, App Store Connect credentials, and any private keys must remain protected GitHub secrets or managed signing assets and must not be committed. App Store readiness requires owner-controlled Apple signing and release validation.

## Workflow safety

The mobile workflow never runs a production deployment and does not use Cloudflare or Supabase production credentials. If the native projects are absent, the workflow reports that status instead of fabricating an artifact.
