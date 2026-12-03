import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SUPABASE_ORIGIN = "https://zlcshyehpcybkwtxnacm.supabase.co";
// The Pages proxy cannot carry a WebSocket upgrade, so room presence connects
// straight to the Worker. Keep those two exact origins allowlisted.
const REALTIME_ORIGIN = "https://storyquest.michaelwagdy4.workers.dev";
const REALTIME_WSS_ORIGIN = "wss://storyquest.michaelwagdy4.workers.dev";
const HEADER_SOURCE = resolve(ROOT, "client/public/_headers");
const WORKER_CONFIG = resolve(ROOT, "wrangler.worker.jsonc");
const WORKER_DEPLOY_SCRIPT = resolve(ROOT, "package.json");
const PAGES_WORKFLOW = resolve(ROOT, ".github/workflows/deploy-cloudflare-pages.yml");

function cspFromHeadersFile(contents: string): string {
  const matches = [...contents.matchAll(/^\s*Content-Security-Policy:\s*(.+)\s*$/gim)];
  expect(matches).toHaveLength(1);
  return matches[0][1].trim();
}

function directivesFromCsp(csp: string): Map<string, string[]> {
  return new Map(
    csp
      .split(";")
      .map(directive => directive.trim())
      .filter(Boolean)
      .map(directive => {
        const [name, ...values] = directive.split(/\s+/);
        return [name, values];
      })
  );
}

async function readPolicy() {
  const contents = await readFile(HEADER_SOURCE, "utf8");
  return { contents, csp: cspFromHeadersFile(contents), directives: directivesFromCsp(cspFromHeadersFile(contents)) };
}

const expectedDirectives: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": ["'self'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com"],
  "img-src": ["'self'", "data:", "blob:", "https:"],
  "connect-src": ["'self'", SUPABASE_ORIGIN, REALTIME_ORIGIN, REALTIME_WSS_ORIGIN],
  "frame-ancestors": ["'self'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
};

describe("StoryQuest CSP regression", () => {
  it("keeps the complete policy and permits only self, Supabase data and the realtime Worker origin for connections", async () => {
    const { directives } = await readPolicy();

    expect(Object.fromEntries(directives)).toEqual(expectedDirectives);
    expect(directives.get("connect-src")).toContain("'self'");
    expect(directives.get("connect-src")).toContain(SUPABASE_ORIGIN);
    expect(directives.get("connect-src")).toContain(REALTIME_WSS_ORIGIN);
    expect(directives.get("connect-src")).not.toContain("https://attacker.example");
    expect(directives.get("connect-src")).not.toContain("*");
    expect(directives.get("connect-src")).not.toContain("https:");
    expect(directives.get("script-src")).not.toContain("'unsafe-eval'");
  });

  it("does not introduce duplicate CSP policies or alter unrelated CSP directives", async () => {
    const { contents, directives } = await readPolicy();

    expect([...contents.matchAll(/^\s*Content-Security-Policy:/gim)]).toHaveLength(1);
    expect(directives.size).toBe(Object.keys(expectedDirectives).length);
    for (const [name, values] of Object.entries(expectedDirectives)) {
      expect(directives.get(name), `${name} should be preserved`).toEqual(values);
    }
  });

  it("keeps the Pages project and Worker deployment targets distinct", async () => {
    const [workerConfig, packageJson, pagesWorkflow] = await Promise.all([
      readFile(WORKER_CONFIG, "utf8"),
      readFile(WORKER_DEPLOY_SCRIPT, "utf8"),
      readFile(PAGES_WORKFLOW, "utf8"),
    ]);

    expect(workerConfig).toMatch(/"name"\s*:\s*"storyquest"/);
    expect(workerConfig).toContain('"directory": "./dist/public"');
    expect(packageJson).toMatch(/"worker:deploy": "node scripts\/prepare-worker-assets\.mjs && wrangler deploy --config wrangler\.worker\.jsonc"/);
    expect(pagesWorkflow).toContain("pages deploy dist/public");
    expect(pagesWorkflow).not.toMatch(/wrangler\s+deploy/);
  });

  it("serves the intended CSP on a real local Wrangler Worker asset response", async () => {
    const build = spawnSync("pnpm", ["run", "build:static"], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      timeout: 120_000,
    });
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);

    const portServer = createServer();
    await new Promise<void>((resolvePromise, reject) => {
      portServer.once("error", reject);
      portServer.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const address = portServer.address();
    if (!address || typeof address === "string") throw new Error("Could not allocate a local test port");
    const port = address.port;
    await new Promise<void>((resolvePromise, reject) => {
      portServer.close(error => (error ? reject(error) : resolvePromise()));
    });

    const worker = spawn(
      "pnpm",
      ["exec", "wrangler", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--config", "wrangler.worker.jsonc"],
      {
        cwd: ROOT,
        stdio: "ignore",
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
      }
    );

    try {
      let response: Response | undefined;
      let lastError = "Worker did not become ready";
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (worker.exitCode !== null) throw new Error(`Local Wrangler exited with code ${worker.exitCode}`);
        try {
          const candidate = await fetch(`http://127.0.0.1:${port}/`);
          if (candidate.ok) {
            response = candidate;
            break;
          }
          lastError = `Worker returned HTTP ${candidate.status}`;
        } catch (error) {
          lastError = String(error);
        }
        await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
      }

      expect(response, lastError).toBeDefined();
      expect(response!.headers.get("content-security-policy")).toBe((await readPolicy()).csp);
      // Auth sessions and tokens travel over this origin; never allow a
      // downgrade to plaintext after the first visit.
      expect(response!.headers.get("strict-transport-security")).toContain("max-age=31536000");
    } finally {
      if (worker.exitCode === null) {
        worker.kill("SIGTERM");
        await new Promise<void>(resolvePromise => {
          const timer = setTimeout(() => {
            worker.kill("SIGKILL");
            resolvePromise();
          }, 3_000);
          worker.once("exit", () => {
            clearTimeout(timer);
            resolvePromise();
          });
        });
      }
    }
  }, 60_000);
});
