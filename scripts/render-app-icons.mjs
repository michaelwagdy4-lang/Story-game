#!/usr/bin/env node
// Renders every app icon and splash screen from the ELIORA logo source
// (brand/eliora-logo.html) with the pre-installed Chromium:
//
//   node scripts/render-app-icons.mjs
//
// - Web: favicon, PWA icons (regular + maskable) and the Apple touch icon.
// - Android: legacy square and round launcher icons, the adaptive-icon
//   background / foreground / monochrome (themed icon) layers, and the
//   portrait and landscape splash screens at every density.
// The same Android resources serve both the Player and the Admin flavour.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const source = pathToFileURL(path.join(root, "brand/eliora-logo.html")).href;
const web = path.join(root, "client/public/icons");
const res = path.join(root, "android/app/src/main/res");
const work = mkdtempSync(path.join(tmpdir(), "eliora-icons-"));

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });

/** Screenshot one mode of the logo at exactly width x height pixels. */
async function shot(mode, file, width, height = width) {
  const square = width === height;
  const scale = square ? width / 800 : 1;
  const page = await browser.newPage({
    viewport: square ? { width: 800, height: 800 } : { width, height },
    deviceScaleFactor: scale,
  });
  await page.goto(`${source}#${mode}`);
  await page.waitForSelector("body[data-ready='1']");
  await page.waitForTimeout(250);
  const opaque = mode.startsWith("splash") || ["icon", "icon-maskable", "android-background"].includes(mode);
  await page.screenshot({ path: file, omitBackground: !opaque });
  await page.close();
}

/** Post-process with Pillow: exact size, round mask, or a white silhouette. */
function pillow(op, input, output, size) {
  execFileSync("python3", ["-I", "-c", PILLOW, op, input, output, String(size)], { stdio: "inherit" });
}
const PILLOW = `
import sys
from PIL import Image, ImageDraw
op, src, dst, size = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
im = Image.open(src).convert("RGBA")
w, h = im.size
if op == "resize":
    if (w, h) != (size, size): im = im.resize((size, size), Image.LANCZOS)
elif op == "round":
    im = im.resize((size * 4, size * 4), Image.LANCZOS)
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, im.size[0] - 1, im.size[1] - 1), fill=255)
    im.putalpha(mask)
    im = im.resize((size, size), Image.LANCZOS)
elif op == "mono":
    alpha = im.getchannel("A").point(lambda a: 255 if a > 110 else 0)
    im = Image.new("RGBA", im.size, (255, 255, 255, 0))
    im.putalpha(alpha)
    if im.size != (size, size): im = im.resize((size, size), Image.LANCZOS)
if op == "copy": im = im.convert("RGB")
im.save(dst, optimize=True)
`;

const tmp = name => path.join(work, name);

// Web icons.
await shot("icon", tmp("icon-1024.png"), 1024);
await shot("icon-maskable", tmp("maskable-1024.png"), 1024);
for (const [file, size] of [["eliora-48.png", 48], ["eliora-192.png", 192], ["eliora-512.png", 512], ["apple-touch-icon.png", 180]]) {
  pillow("resize", tmp("icon-1024.png"), path.join(web, file), size);
}
pillow("resize", tmp("maskable-1024.png"), path.join(web, "eliora-maskable-512.png"), 512);

// Android launcher icons.
await shot("android-background", tmp("bg.png"), 432);
await shot("android-foreground", tmp("fg.png"), 432);
await shot("android-monochrome", tmp("mono.png"), 432);
for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  const dir = path.join(res, `mipmap-${density}`);
  const layer = Math.round(108 * scale);
  const legacy = Math.round(48 * scale);
  pillow("resize", tmp("bg.png"), path.join(dir, "ic_launcher_background.png"), layer);
  pillow("resize", tmp("fg.png"), path.join(dir, "ic_launcher_foreground.png"), layer);
  pillow("mono", tmp("mono.png"), path.join(dir, "ic_launcher_monochrome.png"), layer);
  pillow("resize", tmp("icon-1024.png"), path.join(dir, "ic_launcher.png"), legacy);
  pillow("round", tmp("icon-1024.png"), path.join(dir, "ic_launcher_round.png"), legacy);
}

// Android splash screens.
const splash = {
  "drawable/splash.png": [480, 320],
  "drawable-land-mdpi/splash.png": [480, 320],
  "drawable-land-hdpi/splash.png": [800, 480],
  "drawable-land-xhdpi/splash.png": [1280, 720],
  "drawable-land-xxhdpi/splash.png": [1600, 960],
  "drawable-land-xxxhdpi/splash.png": [1920, 1280],
  "drawable-port-mdpi/splash.png": [320, 480],
  "drawable-port-hdpi/splash.png": [480, 800],
  "drawable-port-xhdpi/splash.png": [720, 1280],
  "drawable-port-xxhdpi/splash.png": [960, 1600],
  "drawable-port-xxxhdpi/splash.png": [1280, 1920],
};
for (const [file, [w, h]] of Object.entries(splash)) {
  await shot(w > h ? "splash-land" : "splash-port", tmp("splash.png"), w, h);
  pillow("copy", tmp("splash.png"), path.join(res, file), 0);
}
await browser.close();
rmSync(work, { recursive: true, force: true });
console.log("Rendered web icons, Android launcher icons and splash screens");
