#!/usr/bin/env node
// Renders the Android adaptive-icon foreground and monochrome (themed icon)
// layers from client/public/favicon.svg with the pre-installed Chromium.
//
//   node scripts/render-android-icons.mjs
//
// The mark is cropped to its glyph and drawn 58dp tall on the 108dp canvas, so
// every pixel stays inside the 66dp safe circle that launchers never mask.
// The background layer is drawable/ic_launcher_background_gradient.xml.
import { readFileSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
const root = path.resolve(import.meta.dirname, "..");
const svg = readFileSync(path.join(root, "client/public/favicon.svg"), "utf8");
const mark = svg.replace(/<rect x="2"[^>]*\/>/, "").replace('viewBox="0 0 64 64"', 'viewBox="8 5 48 49"');
const mono = mark
  .replace(/<circle cx="32" cy="28" r="22"[^>]*\/>/, "")
  .replace(/fill="url\(#star\)"/, 'fill="#fff"')
  .replace(/stroke="url\(#arc\)"/, 'stroke="#fff"')
  .replace(/fill="#fff3c4"|fill="#c9bbff"/g, 'fill="#fff"')
  .replace('stroke="#4fd8ff"', 'stroke="#fff"');

// Lets sandboxes with a preinstalled Chromium reuse it instead of downloading.
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
const page = await browser.newPage();
async function render(file, px, art, glyphDp) {
  const size = Math.round((px * glyphDp) / 108);
  await page.setViewportSize({ width: px, height: px });
  await page.setContent(
    `<html><body style="margin:0;width:${px}px;height:${px}px;display:grid;place-items:center;background:transparent">${art.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`
  );
  await page.screenshot({ path: file, omitBackground: true });
}
const res = path.join(root, "android/app/src/main/res");
for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  await render(path.join(res, `mipmap-${density}/ic_launcher_foreground.png`), 108 * scale, mark, 58);
  await render(path.join(res, `mipmap-${density}/ic_launcher_monochrome.png`), 108 * scale, mono, 56);
}
await browser.close();
console.log("Rendered Android adaptive icon layers");
