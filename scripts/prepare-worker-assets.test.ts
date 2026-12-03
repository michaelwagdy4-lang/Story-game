import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const SCRIPT = join(ROOT, "scripts/prepare-worker-assets.mjs");

describe("Worker static assets", () => {
  it("drops the Pages-only _redirects file that the Workers API rejects", () => {
    const dir = mkdtempSync(join(tmpdir(), "worker-assets-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    writeFileSync(join(dir, "_redirects"), "/*    /index.html    200\n");
    execFileSync(process.execPath, [SCRIPT, dir]);
    expect(existsSync(join(dir, "_redirects"))).toBe(false);
    expect(existsSync(join(dir, "index.html"))).toBe(true);
  });

  it("runs before every wrangler command that uploads dist/public", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts as Record<string, string>;
    for (const name of ["worker:dev", "worker:deploy", "worker:dry-run"]) {
      expect(scripts[name]).toMatch(/^node scripts\/prepare-worker-assets\.mjs && wrangler /);
    }
    // The Worker serves the SPA fallback itself, so the file is not needed there.
    expect(readFileSync(join(ROOT, "wrangler.worker.jsonc"), "utf8")).toContain('"not_found_handling": "single-page-application"');
    // Pages still gets its SPA fallback from the source file.
    expect(readFileSync(join(ROOT, "client/public/_redirects"), "utf8")).toContain("/index.html");
  });
});
