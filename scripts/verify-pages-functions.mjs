#!/usr/bin/env node
/**
 * Verifies the Cloudflare Pages layer locally, in the real Workers runtime.
 *
 * `functions/api/[[path]].ts` and the static build can be checked without any
 * Cloudflare credentials: `wrangler pages dev` runs them on workerd (the same
 * engine used in production), and a stub API stands in for the Express server.
 *
 * Asserts:
 *   1. GET  /api/health            is proxied, and the API sees x-forwarded-host/proto
 *   2. response headers            no-store + security headers are applied
 *   3. Set-Cookie                  survives the proxy (sessions stay first-party)
 *   4. POST /api/trpc/...          method, JSON body and cookies are forwarded intact
 *   5. GET  / and a deep link      serve index.html (SPA fallback)
 *   6. GET  /assets/<file>         hashed assets are immutable
 *   7. API_ORIGIN unset            /api/* returns 503 JSON and the SPA still loads
 *
 * Usage:  pnpm build:static && pnpm cf:verify
 * Exit:   0 = all assertions passed, 1 = failure, 2 = setup problem.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(ROOT, "dist", "public");
const WRANGLER = path.join(ROOT, "node_modules", ".bin", "wrangler");

const results = [];
const children = [];

function pass(label, detail) {
  results.push({ ok: true, label });
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ""}`);
}

function fail(label, detail) {
  results.push({ ok: false, label, detail });
  console.log(`[FAIL] ${label}${detail ? ` — ${detail}` : ""}`);
}

function check(condition, label, detail) {
  if (condition) pass(label, detail);
  else fail(label, detail);
  return Boolean(condition);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startStubApi() {
  const stub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "storyquest_session=stub; Path=/; HttpOnly; SameSite=Lax",
      });
      res.end(
        JSON.stringify({
          url: req.url,
          method: req.method,
          body,
          cookie: req.headers.cookie ?? null,
          forwardedHost: req.headers["x-forwarded-host"] ?? null,
          forwardedProto: req.headers["x-forwarded-proto"] ?? null,
        }),
      );
    });
  });

  return new Promise((resolve) => {
    stub.listen(0, "127.0.0.1", () => resolve({ server: stub, port: stub.address().port }));
  });
}

function startPagesDev(port, binding) {
  const args = ["pages", "dev", OUT_DIR, "--port", String(port), "--ip", "127.0.0.1"];
  if (binding) args.push("--binding", binding);

  const child = spawn(WRANGLER, args, {
    cwd: ROOT,
    env: { ...process.env, BROWSER: "none", WRANGLER_SEND_METRICS: "false", CI: "1" },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logs = [];
  const capture = (buf) => {
    logs.push(buf.toString());
    if (logs.length > 200) logs.shift();
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);

  children.push(child);
  return { child, logs: () => logs.join("") };
}

async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.status < 500) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function stop(child) {
  if (child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 1_500));
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

async function phaseProxy(stubPort) {
  const port = await freePort();
  const pages = startPagesDev(port, `API_ORIGIN=http://127.0.0.1:${stubPort}`);
  const base = `http://127.0.0.1:${port}`;

  const ready = await waitFor(`${base}/api/health`);
  if (!ready) {
    fail("wrangler pages dev started with API_ORIGIN", "timed out waiting for the local runtime");
    console.log(pages.logs().slice(-3000));
    return false;
  }
  pass("wrangler pages dev started with API_ORIGIN", `port ${port}`);

  // 1 + 2. Proxy and headers.
  const health = await fetch(`${base}/api/health`);
  const healthBody = await health.json().catch(() => null);

  check(health.status === 200, "GET /api/health is proxied", `status ${health.status}`);
  check(healthBody?.url === "/api/health", "request path reaches the API unchanged", `url=${healthBody?.url}`);
  check(
    healthBody?.forwardedHost === `127.0.0.1:${port}`,
    "x-forwarded-host is set for the API",
    `x-forwarded-host=${healthBody?.forwardedHost}`,
  );
  check(
    healthBody?.forwardedProto === "http",
    "x-forwarded-proto is set for the API",
    `x-forwarded-proto=${healthBody?.forwardedProto}`,
  );
  check(
    health.headers.get("cache-control") === "no-store",
    "API responses are not cached",
    `cache-control=${health.headers.get("cache-control")}`,
  );
  check(
    health.headers.get("x-content-type-options") === "nosniff" &&
      health.headers.get("x-frame-options") === "SAMEORIGIN",
    "security headers are applied to API responses",
  );

  // 3. Cookies.
  check(
    (health.headers.get("set-cookie") ?? "").includes("storyquest_session=stub"),
    "Set-Cookie from the API reaches the browser",
  );

  // 4. POST body + method + cookie.
  const post = await fetch(`${base}/api/trpc/game.draw`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "storyquest_session=client" },
    body: JSON.stringify({ json: { roomCode: "ABC123" } }),
  });
  const postBody = await post.json().catch(() => null);
  check(post.status === 200, "POST /api/trpc/... is proxied", `status ${post.status}`);
  check(postBody?.method === "POST", "HTTP method is preserved", `method=${postBody?.method}`);
  check(
    postBody?.body === JSON.stringify({ json: { roomCode: "ABC123" } }),
    "JSON request body is forwarded intact",
    postBody?.body,
  );
  check(
    postBody?.cookie === "storyquest_session=client",
    "client cookies are forwarded to the API",
    `cookie=${postBody?.cookie}`,
  );

  // 5. SPA routes.
  const root = await fetch(`${base}/`);
  const deepLink = await fetch(`${base}/play/ABC123/1`);
  check(
    root.status === 200 && (root.headers.get("content-type") ?? "").includes("text/html"),
    "GET / serves the SPA",
    `status ${root.status}`,
  );
  check(
    deepLink.status === 200 && (deepLink.headers.get("content-type") ?? "").includes("text/html"),
    "deep link /play/ABC123/1 falls back to index.html",
    `status ${deepLink.status}`,
  );
  const html = await deepLink.text();
  check(html.includes("<div id=\"root\""), "the fallback is the real index.html", "found #root");

  // 6. Immutable hashed assets (_headers rule).
  const assetsDir = path.join(OUT_DIR, "assets");
  const assetFile = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).find((f) => f.endsWith(".js"))
    : undefined;
  if (assetFile) {
    const asset = await fetch(`${base}/assets/${assetFile}`);
    check(
      asset.status === 200 && (asset.headers.get("cache-control") ?? "").includes("immutable"),
      "hashed assets are served immutable",
      `cache-control=${asset.headers.get("cache-control")}`,
    );
  } else {
    fail("hashed assets are served immutable", "no JS file found in dist/public/assets");
  }

  await stop(pages.child);
  return true;
}

async function phaseNoBinding() {
  const port = await freePort();
  const pages = startPagesDev(port, null);
  const base = `http://127.0.0.1:${port}`;

  if (!(await waitFor(`${base}/`))) {
    fail("wrangler pages dev started without API_ORIGIN", "timed out waiting for the local runtime");
    console.log(pages.logs().slice(-3000));
    return false;
  }

  // 7. Misconfiguration is loud, not silent.
  const health = await fetch(`${base}/api/health`);
  const body = await health.json().catch(() => null);
  check(health.status === 503, "missing API_ORIGIN returns 503", `status ${health.status}`);
  check(
    typeof body?.error === "string" && body.error.includes("API_ORIGIN"),
    "the 503 explains the missing API_ORIGIN",
    body?.error,
  );
  const root = await fetch(`${base}/`);
  check(root.status === 200, "the SPA still loads without API_ORIGIN", `status ${root.status}`);

  await stop(pages.child);
  return true;
}

async function main() {
  if (!fs.existsSync(path.join(OUT_DIR, "index.html"))) {
    console.error(`[FAIL] ${path.relative(ROOT, OUT_DIR)}/index.html is missing. Run \`pnpm build:static\` first.`);
    process.exitCode = 2;
    return;
  }
  if (!fs.existsSync(WRANGLER)) {
    console.error("[FAIL] wrangler is not installed. Run `pnpm install`.");
    process.exitCode = 2;
    return;
  }

  console.log("Verifying the Cloudflare Pages layer on the local Workers runtime (workerd).\n");

  const { server: stub, port: stubPort } = await startStubApi();
  try {
    await phaseProxy(stubPort);
    await phaseNoBinding();
  } finally {
    stub.close();
  }
}

main()
  .catch((error) => {
    console.error(`[FAIL] ${error?.stack ?? error}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const child of children) await stop(child);
    const failed = results.filter((r) => !r.ok);
    console.log(
      `\n${results.length - failed.length}/${results.length} checks passed` +
        (failed.length ? ` — ${failed.length} failed` : ""),
    );
    if (failed.length && process.exitCode === undefined) process.exitCode = 1;
    else if (!failed.length && process.exitCode !== 2) process.exitCode = 0;
  });
