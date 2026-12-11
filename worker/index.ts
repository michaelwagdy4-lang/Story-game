// Cloudflare Worker entry point.
//
// Routes:
//   GET  /api/health          liveness + database probe
//   GET  /api/config          public runtime config (Supabase URL + anon key)
//   GET  /api/config.js       same values as a script for the SPA
//   *    /api/trpc/*          tRPC over HTTP (superjson), same contract as before
//   GET  /api/ws/room/:code   WebSocket → RoomCoordinator Durable Object
//   *                         static SPA assets (single-page fallback)
//
// The Express server is still present in `server/` during the cutover; nothing
// here calls it.

import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { resolveUser } from "./auth";
import { trpcPathNeedsUser } from "./trpcPaths";
import { adminClient } from "./supabase";
import { assertConfigured, publicConfig, type Env } from "./env";
import { appRouter, parseKnownPieces } from "./router";
import { RoomCoordinator } from "./room";
import { JoinRateLimiter } from "./joinRateLimit";
import {
  healthFailure,
  isHealthFailure,
  logHealthFailure,
  runHealthProbe,
  type HealthProbe,
} from "./healthDiagnostics";

export { RoomCoordinator };

const SECURITY_HEADERS: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

// ---------------------------------------------------------------------------
// Rate limiting
//
// A fixed window per isolate. Cloudflare runs many isolates, so this is a
// speed bump against accidental floods rather than a global quota; the Durable
// Object and the database constraints remain the authority for game actions.
// ---------------------------------------------------------------------------

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const joinRateLimiter = new JoinRateLimiter();

function rateLimit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfter: 0 };
  }
  existing.count += 1;
  if (existing.count > limit) {
    return { allowed: false, retryAfter: Math.ceil((existing.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfter: 0 };
}

// A whole group often plays from one Wi-Fi network, so many players share one
// IP address: every move makes every player reload the game state. The
// per-device budget is what one browser may use; the per-IP ceiling is high
// enough for a full room on one network and still stops a runaway client.
// (Measured with `pnpm load:test`: 25 players on one IP against the old
// 120/600-per-IP limits had 692 state reads and 63 moves refused in 20 s.)
export const TRPC_LIMITS = {
  device: { write: 120, read: 1_200 },
  ip: { write: 3_000, read: 60_000 },
  windowMs: 60_000,
} as const;

/** The random id each browser keeps for itself (see client/src/lib/deviceId.ts). */
function deviceKey(request: Request): string | null {
  const value = request.headers.get("x-sq-device")?.trim() ?? "";
  return /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : null;
}

export function trpcRateLimit(request: Request): { allowed: boolean; retryAfter: number } {
  const kind = request.method !== "GET" ? "write" : "read";
  const ip = clientKey(request);
  const perIp = rateLimit(`ip:${ip}:${kind}`, TRPC_LIMITS.ip[kind], TRPC_LIMITS.windowMs);
  if (!perIp.allowed) return perIp;
  const device = deviceKey(request);
  // A request without a device id (an old open tab, a script) is held to the
  // per-device budget for its IP, as before this change.
  const key = device ? `device:${ip}:${device}:${kind}` : `ip-only:${ip}:${kind}`;
  return rateLimit(key, TRPC_LIMITS.device[kind], TRPC_LIMITS.windowMs);
}

function clientKey(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

// ---------------------------------------------------------------------------

export async function health(
  env: Env,
  probe: HealthProbe = () => adminClient(env).from("stories").select("*", { count: "exact", head: true })
): Promise<Response> {
  const startedAt = performance.now();
  try {
    assertConfigured(env);
    await runHealthProbe(probe);
    return json({
      status: "ok",
      service: "storyquest-worker",
      environment: env.ENVIRONMENT ?? "unknown",
      database: "supabase-connected",
      runtime: "cloudflare-workers",
      time: new Date().toISOString(),
    });
  } catch (error) {
    const failure = isHealthFailure(error)
      ? error
      : healthFailure(error, "unexpected-application/configuration");
    try {
      logHealthFailure(failure, performance.now() - startedAt);
    } catch {
      // Diagnostics must never replace or hide the original health failure.
    }
    return json(
      {
        status: "degraded",
        service: "storyquest-worker",
        database: "unavailable",
        error: "Database health check failed",
      },
      503
    );
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": env.APP_ORIGIN ?? url.origin,
          "access-control-allow-headers": "authorization,content-type,x-sq-device,x-sq-known-pieces",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-max-age": "86400",
        },
      });
    }

    if (url.pathname === "/api/health") return health(env);

    if (url.pathname === "/api/config") {
      try {
        assertConfigured(env);
        return json(publicConfig(env));
      } catch (error) {
        // The message names the missing bindings: log it, don't publish it.
        console.error("[config]", (error as Error).message);
        return json({ error: "Service not configured" }, 503);
      }
    }

    if (url.pathname === "/api/config.js") {
      try {
        assertConfigured(env);
        const config = publicConfig(env);
        return new Response(
          `window.__STORYQUEST_CONFIG__ = ${JSON.stringify(config)};`,
          {
            headers: {
              "content-type": "application/javascript; charset=utf-8",
              "cache-control": "no-store",
              ...SECURITY_HEADERS,
            },
          }
        );
      } catch (error) {
        // The message names the missing bindings: log it, don't publish it.
        console.error("[config]", (error as Error).message);
        return json({ error: "Service not configured" }, 503);
      }
    }

    if (url.pathname.startsWith("/api/trpc")) {
      const limit = trpcRateLimit(request);
      if (!limit.allowed) {
        return json({ error: "Too many requests" }, 429, { "retry-after": String(limit.retryAfter) });
      }

      try {
        return await fetchRequestHandler({
          endpoint: "/api/trpc",
          req: request,
          router: appRouter,
          createContext: async (): Promise<{
            db: ReturnType<typeof adminClient>;
            user: Awaited<ReturnType<typeof resolveUser>>;
            env: Env;
            clientIp: string;
            joinRateLimiter: JoinRateLimiter;
            knownPieces: string[];
          }> => {
            assertConfigured(env);
            return {
              db: adminClient(env),
              user: trpcPathNeedsUser(url.pathname) ? await resolveUser(request, env) : null,
              env,
              clientIp: clientKey(request),
              joinRateLimiter,
              knownPieces: parseKnownPieces(request.headers.get("x-sq-known-pieces")),
            };
          },
          onError({ error, path }) {
            if (error.code === "INTERNAL_SERVER_ERROR") {
              console.error("[trpc] internal error", path, error.message);
            }
          },
        });
      } catch (error) {
        console.error("[worker] trpc failure", (error as Error)?.message);
        return json({ error: "API unavailable" }, 503);
      }
    }

    const roomMatch = /^\/api\/ws\/room\/([A-Za-z0-9]{4,16})$/.exec(url.pathname);
    if (roomMatch) {
      // Only an upgrade reaches the Durable Object. Without this guard a client
      // could POST to the same path and reach the internal broadcast routes.
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "Expected a WebSocket upgrade" }, 426);
      }
      const namespace = env.ROOM_COORDINATOR as unknown as DurableObjectNamespace;
      const id = namespace.idFromName(roomMatch[1].toUpperCase());
      return namespace.get(id).fetch(request);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "Not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
