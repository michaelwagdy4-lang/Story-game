import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOBILE_WORKFLOW = resolve(ROOT, ".github/workflows/mobile.yml");
const WORKER_WORKFLOW = resolve(ROOT, ".github/workflows/deploy-worker.yml");
const APP_GRADLE = resolve(ROOT, "android/app/build.gradle");
const CAP_CONFIG = resolve(ROOT, "capacitor.config.ts");

const PLAYER_PACKAGE = "com.storyquest.educationalpuzzle";
const ADMIN_PACKAGE = "com.storyquest.educationalpuzzle.admin";
const PRODUCTION_URL = "https://story-game-ck6.pages.dev";

describe("StoryQuest Android release pipeline", () => {
  it("builds both flavored APKs and treats a missing Android project as a failure", async () => {
    const workflow = await readFile(MOBILE_WORKFLOW, "utf8");

    expect(workflow).toContain("assemblePlayer${VARIANTS}");
    expect(workflow).toContain("assembleAdmin${VARIANTS}");
    expect(workflow).toContain("ELIORA-Android-${{ github.sha }}");
    expect(workflow).toContain("if-no-files-found: error");
    // A missing project must not produce a green run.
    expect(workflow).toContain("android/ project is missing");
    expect(workflow).toMatch(/exit 1/);
    expect(workflow).not.toContain("Android build is not configured");
    // Manual publishing of a versioned pre-release.
    expect(workflow).toContain("gh release create");
    expect(workflow).toContain("workflow_dispatch");
    expect(workflow).toContain("branches: [main, \"security/**\"]");
  });

  it("declares two independently installable flavors with distinct package ids", async () => {
    const gradle = await readFile(APP_GRADLE, "utf8");

    expect(gradle).toContain(`applicationId "${PLAYER_PACKAGE}"`);
    expect(gradle).toContain(`applicationId "${ADMIN_PACKAGE}"`);
    expect(gradle).toContain('productFlavors {');
    expect(gradle).toContain('flavorDimensions "variant"');
    expect(gradle).toContain('resValue "string", "app_name", "ELIORA"');
    expect(gradle).toContain('resValue "string", "app_name", "ELIORA Admin"');
  });

  it("keeps the packaged app pointed at the verified production origin", async () => {
    const config = await readFile(CAP_CONFIG, "utf8");

    expect(config).toContain(PRODUCTION_URL);
    expect(config).toContain("webDir: \"dist/public\"");
    // No privileged credentials may be embedded in the shell.
    expect(config).not.toMatch(/service_role/i);
    expect(config).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("deploys the Worker with Wrangler from the verified configuration", async () => {
    const workflow = await readFile(WORKER_WORKFLOW, "utf8");

    expect(workflow).toContain("pnpm worker:deploy");
    expect(workflow).toContain("CLOUDFLARE_API_TOKEN");
    expect(workflow).toContain("supabase-connected");
    expect(workflow).toContain("workflow_dispatch");
  });

  it("reads the Cloudflare secrets from the MicEnv environment and builds before deploying", async () => {
    const workflow = await readFile(WORKER_WORKFLOW, "utf8");

    // The secrets live in the MicEnv GitHub Environment; a job that does not
    // declare it sees them as empty and fails with "Missing secret(s)".
    expect(workflow).toMatch(/environment:\s*\n\s*name: MicEnv/);
    // The Worker serves ./dist/public, so the SPA must be built in the same job.
    expect(workflow.indexOf("run: pnpm build:static")).toBeGreaterThan(-1);
    expect(workflow.indexOf("run: pnpm build:static")).toBeLessThan(workflow.indexOf("run: pnpm worker:deploy"));
    // Automatic deploys only follow a green CI on main.
    expect(workflow).toContain("workflows: [CI]");
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
  });

  it("publishes a signed, versioned ELIORA-Android.apk", async () => {
    const workflow = await readFile(resolve(ROOT, ".github/workflows/mobile.yml"), "utf8");
    const gradle = await readFile(resolve(ROOT, "android/app/build.gradle"), "utf8");

    expect(workflow).toContain("artifacts/ELIORA-Android.apk");
    // A release APK without a signature cannot be installed; the job must refuse it.
    expect(workflow).toContain("apksigner");
    expect(workflow).toContain("is not signed");
    // Release signing comes from the protected CI secrets, never from a committed key.
    expect(gradle).toMatch(/signingConfig signingConfigs\.release/);
    expect(gradle).toContain('System.getenv("ANDROID_KEYSTORE_FILE")');
    // The workflow and Gradle agree on the version that ships.
    const code = /versionCode (\d+)/.exec(gradle)?.[1];
    const name = /versionName "([^"]+)"/.exec(gradle)?.[1];
    expect(workflow).toContain(`APP_VERSION: "${name}"`);
    expect(workflow).toContain(`VERSION_CODE: "${code}"`);
  });

  it("reads the release keystore from the MicEnv environment only for manual release builds on main", async () => {
    const workflow = await readFile(MOBILE_WORKFLOW, "utf8");
    expect(workflow).toContain(
      "environment: ${{ (github.event_name == 'workflow_dispatch' && inputs.build_release && github.ref == 'refs/heads/main') && 'MicEnv' || '' }}",
    );
    expect(workflow).toContain("secrets.ANDROID_KEYSTORE_BASE64");
  });
});

describe("ELIORA Android launcher icon", () => {
  const res = resolve(ROOT, "android/app/src/main/res");

  it.each(["ic_launcher.xml", "ic_launcher_round.xml"])("%s is an adaptive icon with background, foreground and themed layers", async file => {
    const xml = await readFile(resolve(res, "mipmap-anydpi-v26", file), "utf8");
    expect(xml).toContain('<background android:drawable="@mipmap/ic_launcher_background"/>');
    expect(xml).toContain('android:drawable="@mipmap/ic_launcher_foreground"');
    expect(xml).toContain('<monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>');
  });

  it("ships every density of the launcher layers and legacy icons", async () => {
    for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
      for (const layer of [
        "ic_launcher_background.png",
        "ic_launcher_foreground.png",
        "ic_launcher_monochrome.png",
        "ic_launcher.png",
        "ic_launcher_round.png",
      ]) {
        const png = await readFile(resolve(res, `mipmap-${density}`, layer));
        expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
      }
    }
  });
});
