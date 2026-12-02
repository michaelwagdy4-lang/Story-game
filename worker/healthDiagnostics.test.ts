import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env";
import { health } from "./index";
import { adminClient } from "./supabase";
import {
  fetchWithFailureTag,
  healthFailure,
  isHealthFailure,
  logHealthFailure,
  runHealthProbe,
} from "./healthDiagnostics";

const TEST_ENV = {
  SUPABASE_URL: "https://health-tests.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "server-only-test-key",
  SUPABASE_ANON_KEY: "publishable-test-key",
  ENVIRONMENT: "test",
} as unknown as Env;

const fixed503 = {
  status: "degraded",
  service: "storyquest-worker",
  database: "unavailable",
  error: "Database health check failed",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function failureFrom(probe: Parameters<typeof runHealthProbe>[0]): Promise<any> {
  return runHealthProbe(probe).then(() => undefined, error => error);
}

describe("fetch boundary and wrapped exceptions", () => {
  it("uses the actual adminClient fetch wrapper for a real stories query", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("transport failure with secret token");
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = adminClient({
      ...TEST_ENV,
      SUPABASE_URL: "https://actual-client-health-test.supabase.co",
    } as Env);
    const failure = await failureFrom(() => client.from("stories").select("*", { count: "exact", head: true }));

    expect(fetchMock).toHaveBeenCalled();
    // Supabase/PostgREST 2.120.0 catches fetch rejection and returns it in the
    // explicit `error` result slot; it does not preserve the thrown identity.
    expect(failure).toMatchObject({ category: "postgrest-response" });
  }, 15_000);

  it("classifies a fetch failure wrapped through cause as network/fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("actual fetch failure");
    });
    vi.stubGlobal("fetch", fetchMock);

    let tagged: unknown;
    try {
      await fetchWithFailureTag("https://example.test");
    } catch (error) {
      tagged = error;
    }

    const failure = await failureFrom(async () => {
      throw { cause: { cause: tagged } };
    });
    expect(failure).toMatchObject({ category: "network/fetch-exception" });
  });

  it("does not classify an outside TypeError or look-alike as network/fetch", async () => {
    await expect(failureFrom(async () => { throw new TypeError("application error"); }))
      .resolves.toMatchObject({ category: "unexpected-application/configuration" });
    await expect(failureFrom(async () => { throw ({ cause: new TypeError("not fetch") }); }))
      .resolves.toMatchObject({ category: "unexpected-application/configuration" });
  });
});

describe("probe validation", () => {
  it("classifies only the explicit result error slot as PostgREST", async () => {
    const failure = await failureFrom(async () => ({ data: null, error: { code: "42P01", status: 404 } }));
    expect(failure).toMatchObject({ category: "postgrest-response" });
  });

  it.each([null, undefined, {}, { data: null }])("rejects malformed result %p", async value => {
    const failure = await failureFrom(async () => value as never);
    expect(failure).toMatchObject({ category: "unexpected-application/configuration" });
  });

  it("handles throwing Proxy has traps and throwing getters", async () => {
    const proxy = new Proxy({}, { has: () => { throw new Error("has trap"); } });
    const getter = Object.defineProperty({ data: null }, "error", {
      get: () => { throw new Error("getter"); },
    });

    await expect(failureFrom(async () => proxy as never))
      .resolves.toMatchObject({ category: "unexpected-application/configuration" });
    await expect(failureFrom(async () => getter as never))
      .resolves.toMatchObject({ category: "unexpected-application/configuration" });
  });

  it("does not trust malformed internal health failures or throwing categories", async () => {
    expect(isHealthFailure({ category: "postgrest-response" })).toBe(false);
    const malformed = Object.defineProperty({}, "category", { get: () => { throw new Error("category"); } });
    expect(isHealthFailure(malformed)).toBe(false);
    expect(isHealthFailure(healthFailure(new Error("x"), "unexpected-application/configuration"))).toBe(true);
  });
});

describe("health response and diagnostics", () => {
  it("returns the fixed 503 body and never exposes internal values", async () => {
    const response = await health(TEST_ENV, async () => {
      throw new Error("message details hint https://internal.example/token=secret");
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(fixed503);
  });

  it("returns 200 for a successful probe", async () => {
    const response = await health(TEST_ENV, async () => ({ data: null, error: null }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", database: "supabase-connected" });
  });

  it("logs only category, validated status/code, and finite duration", () => {
    const logger = vi.fn();
    const failure = healthFailure(
      { status: 503, code: "PGRST301", message: "secret", details: "private", hint: "token" },
      "postgrest-response"
    );
    logHealthFailure(failure, Number.NaN, logger);
    expect(logger).toHaveBeenCalledWith("[health] database probe failed", {
      category: "postgrest-response",
      status: 503,
      code: "PGRST301",
      durationMs: 0,
    });
    expect(JSON.stringify(logger.mock.calls)).not.toContain("secret");
    expect(JSON.stringify(logger.mock.calls)).not.toContain("private");
    expect(JSON.stringify(logger.mock.calls)).not.toContain("token");
  });

  it("does not hide a health failure when logging throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { throw new Error("logger down"); });
    const response = await health(TEST_ENV, async () => { throw new Error("database details"); });
    expect(warn).toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(fixed503);
  });
});
