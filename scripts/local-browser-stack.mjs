#!/usr/bin/env node
// Local browser-acceptance stack: real Workerd + Durable Object + PGlite/PostgREST
// + the built SPA, all on one origin — the same shape as a deployed preview.
//
//   node scripts/local-browser-stack.mjs --port 3000
//
// It seeds a super-admin host account (so the room studio can create a room),
// a published story with one stage, nine cards across three card categories and
// a 3x3 puzzle, plus per-stage category limits. Rooms are created through the UI,
// exactly as a host would.
//
// Why the front proxy: the PGlite/PostgREST/GoTrue stand-in is bound to
// 127.0.0.1, so a *remote* browser (the cloud preview) cannot reach it and
// sign-in fails with "Failed to fetch". Everything the SPA needs is therefore
// served from one origin:
//
//   /local-supabase/*  → the local Supabase stand-in (Auth + PostgREST)
//   /api/config        → rewritten so `supabaseUrl` is that same-origin path
//   everything else    → wrangler dev (Worker, tRPC, Durable Object, assets)
//
// WebSocket upgrades are piped to the Worker, so `/api/ws/room/:code` works
// through the preview hostname too. Server-side Supabase calls from the Worker
// keep using the loopback URL directly; only the browser-visible config is
// rewritten.
//
// Nothing here touches production or a real Supabase project.

import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import net from "node:net";
import path from "node:path";
import {
  brotliDecompressSync,
  gunzipSync,
  inflateSync,
  zstdDecompressSync,
} from "node:zlib";
import { startLocalSupabase } from "./lib/local-supabase.mjs";

const root = path.resolve(import.meta.dirname, "..");
const portArg = process.argv.indexOf("--port");
const PORT = Number(portArg > -1 ? process.argv[portArg + 1] : 3000);
const HOST_EMAIL = "host@storyquest.test";
const HOST_PASSWORD = "storyquest-host-password";
const PLAYER_EMAIL = "player@storyquest.test";
const PLAYER_PASSWORD = "storyquest-player-password";
const SUPABASE_PREFIX = "/local-supabase";
const LOCAL_SQL_TOKEN = process.env.STORYQUEST_LOCAL_SQL_TOKEN ?? "";

const log = message => console.log(`[stack] ${message}`);

if (!existsSync(path.join(root, "dist", "public", "index.html"))) {
  console.error("[stack] dist/public is missing — run `pnpm build:static` first");
  process.exit(1);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const supabase = await startLocalSupabase({
  root,
  log,
  users: {
    [HOST_EMAIL]: { password: HOST_PASSWORD, role: "super_admin", displayName: "Host Captain" },
    [PLAYER_EMAIL]: { password: PLAYER_PASSWORD, role: "player", displayName: "Guest Player" },
  },
});

const hostId = supabase.users[HOST_EMAIL].id;

async function seed() {
  const story = await supabase.query(
    `insert into public.stories (slug, title, subtitle, status, created_by)
     values ('browser-probe', 'رحلة النور', 'قصة تحقق المتصفح', 'draft', $1) returning id`,
    [hostId]
  );
  const storyId = story.rows[0].id;
  const stage = await supabase.query(
    `insert into public.story_stages (story_id, stage_number, title, subtitle, hint, completion_mode)
     values ($1, 1, 'السور', 'المرحلة الأولى', 'من بنى السور؟', 'maximum') returning id`,
    [storyId]
  );
  const stageId = stage.rows[0].id;

  // PRAYER 1..5, SITUATION 6..7, RESPONSE 8..9 — the acceptance run draws and
  // returns cards until it holds the category it needs, so the order is a
  // convenience, not a guarantee.
  const cards = [
    ["نحميا", "ترك القصر ليبني السور.", "من بنى السور؟", "نحميا", "قاد نحميا البناء.", "نحميا 6", 1],
    ["الصلاة أولًا", "صلّى قبل أن يجيب الملك.", "ما أول ما فعله؟", "صلّى", "الصلاة سبقت الطلب.", "نحميا 2", 1],
    ["ليلة الحراسة", "سهر يحرس السور.", "من حرَس المدينة؟", "نحميا", "الحراسة سبقت العمل.", "نحميا 4", 1],
    ["طلبة مستمرة", "طلب من الله كل يوم.", "كم مرة صلّى؟", "كل يوم", "الصلاة عادة لا حدث.", "نحميا 1", 1],
    ["صوم وتوبة", "صام الشعب واعترف.", "ماذا فعل الشعب؟", "صام", "التوبة سبقت البناء.", "نحميا 9", 1],
    ["الأبواب المحروقة", "أُحرقت الأبواب بالنار.", "ماذا حدث للأبواب؟", "احترقت", "كانت المدينة خرابًا.", "نحميا 1", 2],
    ["خبر مقلق", "جاء الخبر من أورشليم.", "من أين جاء الخبر؟", "أورشليم", "الخبر وصل إلى شوشن.", "نحميا 1", 2],
    ["الجواب الحكيم", "أجاب الملك بثقة.", "كيف أجاب الملك؟", "بثقة", "الحكمة من الله.", "نحميا 2", 3],
    ["الطلب الأخير", "طلب خشبًا للبناء.", "ماذا طلب من الملك؟", "خشبًا", "كل شيء أُعد بعناية.", "نحميا 2", 3],
  ];
  const inserted = [];
  for (const [title, body, question, answer, explanation, reference, categoryId] of cards) {
    const row = await supabase.query(
      `insert into public.cards
         (story_id, stage_id, title, body, question, answer, educational_explanation, biblical_reference, category_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [storyId, stageId, title, body, question, answer, explanation, reference, categoryId]
    );
    inserted.push(row.rows[0].id);
  }

  await supabase.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces)
     values ($1, 3, 3, 9)`,
    [stageId]
  );
  for (let piece = 0; piece < 9; piece += 1) {
    await supabase.query(
      `insert into public.puzzle_pieces
         (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
       values ($1, $2, $3, $4, $5, $6, 33.34, 33.34)`,
      [
        stageId,
        piece,
        Math.floor(piece / 3),
        piece % 3,
        (piece % 3) * 33.34,
        Math.floor(piece / 3) * 33.34,
      ]
    );
  }

  // PRAYER may accept two cards even though one is required ('maximum' mode);
  // SITUATION and RESPONSE accept exactly one. Together they define completion
  // for this stage: one of each.
  await supabase.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, 1, 1, 2), ($1, 2, 1, 1), ($1, 3, 1, 1)`,
    [stageId]
  );

  await supabase.query("update public.stories set status = 'published' where id = $1", [storyId]);
  log(
    `seeded story ${storyId} (1 stage, ${inserted.length} cards in 3 categories, 9 puzzle pieces), host ${HOST_EMAIL}`
  );
}

await seed();

// Optional: apply the real Nahumia seed (the same SQL used against Supabase) and
// publish it, so a browser run can inspect and play the shipped content.
if (process.env.STORYQUEST_SEED_NAHUMIA === "1") {
  const nahumiaSeed = await readFile(
    path.join(root, "supabase", "seed", "20261202_nahumia_cards_seed.sql"),
    "utf8"
  );
  await supabase.db.exec(nahumiaSeed);
  await supabase.query("update public.stories set status = 'published' where slug = 'nahumia'");
  log("seeded Nahumia (6 stages, 24 limits, 240 cards) and published it for the room studio");
}

// ---------------------------------------------------------------------------
// Front proxy: one origin for the SPA, the Worker and the Supabase stand-in.
// ---------------------------------------------------------------------------

const workerPort = await freePort();

/**
 * Decodes an upstream body. Workerd compresses assets for the browser even when
 * the request asks for identity, and a mismatched `content-encoding` through the
 * preview tunnel is what made the SPA arrive as binary garbage. The proxy
 * decompresses here and always answers uncompressed; the tunnel's own edge is
 * then free to compress for the real browser.
 */
function decodeBody(buffer, encoding) {
  const value = String(encoding ?? "").toLowerCase();
  if (!value || value === "identity") return buffer;
  try {
    if (value === "gzip" || value === "x-gzip") return gunzipSync(buffer);
    if (value === "deflate") return inflateSync(buffer);
    if (value === "br") return brotliDecompressSync(buffer);
    if (value === "zstd" && typeof zstdDecompressSync === "function") return zstdDecompressSync(buffer);
  } catch (error) {
    log(`proxy: could not decode ${value} body (${error.message}); passing it through`);
    return buffer;
  }
  return buffer;
}

/**
 * The public origin of the request. The preview tunnel rewrites `Host` to the
 * VM's internal address, so the browser's `Origin`/`Referer` (or an explicit
 * forwarded host) is what the SPA actually talks to.
 */
function requestOrigin(request) {
  const origin = String(request.headers.origin ?? "").trim();
  if (/^https?:\/\//i.test(origin)) return origin.replace(/\/$/, "");
  const referer = String(request.headers.referer ?? "").trim();
  if (/^https?:\/\//i.test(referer)) {
    try {
      return new URL(referer).origin;
    } catch {
      // fall through to the host header
    }
  }
  const forwarded = String(request.headers["x-forwarded-host"] ?? "").split(",")[0].trim();
  if (forwarded) {
    const protocol = String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || "https";
    return `${protocol}://${forwarded}`;
  }
  const host = String(request.headers.host ?? `127.0.0.1:${PORT}`);
  const protocol = /^(localhost|127\.0\.0\.1)/.test(host) ? "http" : "https";
  return `${protocol}://${host}`;
}

function proxyHttp(targetPort, { stripPrefix = "", rewriteConfig = false } = {}) {
  return (request, response) => {
    const rawPath = request.url ?? "/";
    const targetPath = stripPrefix ? rawPath.slice(stripPrefix.length) || "/" : rawPath;
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port: targetPort,
        method: request.method,
        path: targetPath,
        headers: request.headers,
      },
      upstreamResponse => {
        const isConfig =
          rewriteConfig &&
          (targetPath === "/api/config" || targetPath.startsWith("/api/config?"));
        const chunks = [];
        upstreamResponse.on("data", chunk => chunks.push(chunk));
        upstreamResponse.on("end", () => {
          const decoded = decodeBody(Buffer.concat(chunks), upstreamResponse.headers["content-encoding"]);
          const headers = { ...upstreamResponse.headers };
          delete headers["content-encoding"];
          delete headers["content-length"];
          // Workerd answers chunked upstream; a rewritten body with a fixed
          // content-length must not carry both, or HTTP clients (undici, curl)
          // reject the response even though browsers tolerate it.
          delete headers["transfer-encoding"];
          // Keep the tunnel's edge cache out of the loop: this origin is local
          // and disposable, and a cached asset must never outlive the process.
          headers["cache-control"] = "no-store";

          let body = decoded;
          if (isConfig) {
            const raw = decoded.toString("utf8");
            const origin = requestOrigin(request);
            try {
              if (targetPath.startsWith("/api/config.js")) {
                const match = /__STORYQUEST_CONFIG__\s*=\s*(\{.*\});?/s.exec(raw);
                if (match) {
                  const config = JSON.parse(match[1]);
                  config.supabaseUrl = `${origin}${SUPABASE_PREFIX}`;
                  body = Buffer.from(raw.replace(match[1], JSON.stringify(config)), "utf8");
                }
              } else {
                const config = JSON.parse(raw);
                config.supabaseUrl = `${origin}${SUPABASE_PREFIX}`;
                body = Buffer.from(JSON.stringify(config), "utf8");
              }
            } catch {
              // Leave an unexpected payload untouched rather than break /api/config.
            }
          }

          response.writeHead(upstreamResponse.statusCode ?? 502, {
            ...headers,
            "content-length": String(body.length),
          });
          response.end(body);
        });
      }
    );
    upstream.on("error", error => {
      if (response.headersSent) {
        response.end();
        return;
      }
      response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: `upstream unavailable: ${error.message}` }));
    });
    request.pipe(upstream);
  };
}

const toShim = proxyHttp(supabase.port, { stripPrefix: SUPABASE_PREFIX });
const toWorker = proxyHttp(workerPort, { rewriteConfig: true });

const front = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (pathname === `${SUPABASE_PREFIX}/__test__/sql`) {
    const supplied = request.headers["x-storyquest-test-token"];
    const valid =
      request.method === "POST" &&
      LOCAL_SQL_TOKEN.length >= 32 &&
      typeof supplied === "string" &&
      supplied.length === LOCAL_SQL_TOKEN.length &&
      timingSafeEqual(Buffer.from(supplied), Buffer.from(LOCAL_SQL_TOKEN));
    if (!valid) {
      response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ message: "Not found" }));
      return;
    }
  }
  if (pathname === SUPABASE_PREFIX || pathname.startsWith(`${SUPABASE_PREFIX}/`)) {
    toShim(request, response);
    return;
  }
  toWorker(request, response);
});

// WebSocket upgrades: tRPC is plain HTTP, but the room channel is an upgrade.
front.on("upgrade", (request, socket, head) => {
  const rawPath = request.url ?? "/";
  const isSupabase = rawPath === SUPABASE_PREFIX || rawPath.startsWith(`${SUPABASE_PREFIX}/`);
  const targetPort = isSupabase ? supabase.port : workerPort;
  const targetPath = isSupabase ? rawPath.slice(SUPABASE_PREFIX.length) || "/" : rawPath;
  const upstream = net.connect(targetPort, "127.0.0.1", () => {
    const lines = [`${request.method} ${targetPath} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

await new Promise((resolve, reject) => {
  front.once("error", reject);
  front.listen(PORT, "0.0.0.0", resolve);
});
log(`front proxy on 0.0.0.0:${PORT} (worker :${workerPort}, supabase :${supabase.port} at ${SUPABASE_PREFIX})`);

// Use the project's own pnpm binary so the stack can be started from another
// script (or a shell without pnpm on PATH).
const pnpmBin = path.join(root, "node_modules", ".bin", "pnpm");

const wrangler = spawn(
  existsSync(pnpmBin) ? pnpmBin : "pnpm",
  [
    "exec",
    "wrangler",
    "dev",
    "--config",
    "wrangler.worker.jsonc",
    "--port",
    String(workerPort),
    "--ip",
    "127.0.0.1",
    "--var",
    // Through the front proxy, so Storage public URLs are same-origin with the
    // app and the page's CSP (img-src 'self' … https:) allows them locally.
    `SUPABASE_URL:http://127.0.0.1:${PORT}${SUPABASE_PREFIX}`,
    "--var",
    "SUPABASE_SERVICE_ROLE_KEY:local-service-role-key",
    "--var",
    "SUPABASE_ANON_KEY:local-anon-key",
    "--var",
    "ENVIRONMENT:local",
  ],
  // Its own process group: `pnpm exec` does not pass a signal on to wrangler
  // and workerd, so shutdown stops the whole group (they used to outlive us).
  { cwd: root, env: { ...process.env, BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"], detached: true }
);
const stopWrangler = () => {
  try {
    process.kill(-wrangler.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
};
process.once("exit", stopWrangler);

wrangler.stdout.on("data", chunk => process.stdout.write(`[worker] ${chunk}`));
wrangler.stderr.on("data", chunk => process.stderr.write(`[worker] ${chunk}`));

const shutdown = async () => {
  front.close();
  stopWrangler();
  await supabase.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

log(`ready on http://127.0.0.1:${PORT}  (host login: ${HOST_EMAIL} / ${HOST_PASSWORD})`);
