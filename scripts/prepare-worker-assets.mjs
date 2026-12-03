#!/usr/bin/env node
/**
 * Prepare dist/public for upload as Worker static assets.
 *
 * `client/public/_redirects` holds the Cloudflare Pages SPA fallback
 * (`/*  /index.html  200`). Wrangler reads a `_redirects` file in the Worker's
 * assets directory as routing config, and the Workers API rejects that rule as
 * an infinite loop (code 100324), which fails `wrangler deploy`. The Worker does
 * not need it: `assets.not_found_handling = "single-page-application"` in
 * wrangler.worker.jsonc already serves index.html for unknown paths.
 *
 * Pages builds its own copy of the site from the repository, so removing the
 * file from this build output does not affect the Pages deployment.
 */
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const assetsDir = resolve(process.argv[2] ?? "dist/public");
if (!existsSync(resolve(assetsDir, "index.html"))) {
  console.error(`prepare-worker-assets: ${assetsDir}/index.html is missing; run \`pnpm build:static\` first.`);
  process.exit(1);
}
for (const pagesOnly of ["_redirects"]) {
  const file = resolve(assetsDir, pagesOnly);
  if (existsSync(file)) {
    rmSync(file);
    console.log(`prepare-worker-assets: removed Pages-only ${pagesOnly} from ${assetsDir}`);
  }
}
