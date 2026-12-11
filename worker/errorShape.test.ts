import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it, vi } from "vitest";
import worker from "./index";
import type { Env } from "./env";
import { appRouter, type Context } from "./router";
import { appErrorOf, DbError } from "./supabase";
import { FakeSupabase } from "./testing/fake-supabase";

const HOST = { id: "11111111-1111-4111-8111-111111111111", name: "Host", email: "h@example.test", role: "game_host" as const, lastSignedIn: null };

async function call(path: string, context: Partial<Context>, init: RequestInit = {}) {
  const response = await fetchRequestHandler({
    endpoint: "/api/trpc",
    req: new Request(`https://example.test/api/trpc/${path}`, init),
    router: appRouter,
    createContext: async () => ({ db: new FakeSupabase({}) as never, user: null, ...context }) as Context,
  });
  return { status: response.status, body: (await response.json()) as { error: { json: { message: string; data: Record<string, unknown> } } } };
}

describe("error responses sent to clients", () => {
  it("carry no stack trace", async () => {
    const { status, body } = await call("rooms.list", {});
    expect(status).toBe(401);
    expect(body.error.json.data.code).toBe("UNAUTHORIZED");
    expect(body.error.json.data).not.toHaveProperty("stack");
    expect(JSON.stringify(body)).not.toMatch(/\.ts:|\.js:|at /);
  });

  it("hide an unexpected failure's text but keep the code", async () => {
    const db = new FakeSupabase({});
    db.from = (() => {
      throw new Error('relation "secret_internal_table" does not exist');
    }) as never;
    const { status, body } = await call("rooms.stories", { db: db as never, user: HOST });
    expect(status).toBe(500);
    expect(body.error.json.message).toBe("Internal server error");
    expect(body.error.json.data.code).toBe("INTERNAL_SERVER_ERROR");
    expect(JSON.stringify(body)).not.toContain("secret_internal_table");
  });

  it("keep the message and app code of an expected error", async () => {
    const { status, body } = await call(
      "auth.register",
      {},
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { email: "nope", password: "x" } }) }
    );
    expect(status).toBe(400);
    expect(body.error.json.data).toMatchObject({ code: "BAD_REQUEST", appCode: "INVALID_INPUT" });
    expect(body.error.json.data).not.toHaveProperty("stack");
  });

  it("hide a database error code on an internal failure", async () => {
    const db = new FakeSupabase({});
    db.from = (() => {
      throw new DbError("PGRST202", "Could not find the function public.sq_secret(p_x) in the schema cache");
    }) as never;
    const { status, body } = await call("rooms.stories", { db: db as never, user: HOST });
    expect(status).toBe(500);
    expect(body.error.json.data.appCode).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/PGRST202|sq_secret/);
  });
});

describe("game errors safe to show a player", () => {
  it("pass on the game's own CODE: message", () => {
    expect(appErrorOf({ code: "P0001", message: "NO_PLAYERS: No players have joined" })).toEqual({
      code: "NO_PLAYERS",
      message: "No players have joined",
    });
  });

  it("treat anything else as internal", () => {
    expect(appErrorOf({ code: "PGRST202", message: "Could not find the function public.sq_activate_room" })).toBeNull();
    expect(appErrorOf({ code: "42501", message: "permission denied for function sq_activate_room" })).toBeNull();
    expect(appErrorOf(null)).toBeNull();
  });
});

describe("/api/config when the Worker is misconfigured", () => {
  for (const path of ["/api/config", "/api/config.js"]) {
    it(`${path} does not name the missing bindings`, async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const response = await worker.fetch(new Request(`https://example.test${path}`), {} as Env);
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(text).toContain("Service not configured");
      expect(text).not.toMatch(/SUPABASE|binding/i);
    });
  }
});
