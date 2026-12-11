import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: createClientMock }));

type MockAuth = {
  signInWithPassword: ReturnType<typeof vi.fn>;
  getSession: ReturnType<typeof vi.fn>;
  onAuthStateChange: ReturnType<typeof vi.fn>;
};

let auth: MockAuth;

beforeEach(() => {
  vi.resetModules();
  createClientMock.mockReset();
  auth = {
    signInWithPassword: vi.fn().mockResolvedValue({ error: null }),
    getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    onAuthStateChange: vi
      .fn()
      .mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
  };
  createClientMock.mockReturnValue({ auth });
  vi.stubGlobal("window", {
    location: {
      origin: "https://storyquest.michaelwagdy4.workers.dev",
      href: "https://storyquest.michaelwagdy4.workers.dev/login",
    },
    history: { state: null, replaceState: vi.fn() },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        supabaseUrl: "https://example-project.supabase.co",
        supabaseAnonKey: "publishable-test-value",
        realtimePath: "/realtime/v1",
      }),
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Supabase sign-in", () => {
  it("preserves password sign-in and primes its returned session", async () => {
    auth.getSession.mockResolvedValueOnce({
      data: { session: { access_token: "mock-session-value" } },
    });
    const { signIn } = await import("./supabase");

    await expect(
      signIn("player@example.test", "mock-password-only")
    ).resolves.toBeUndefined();

    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "player@example.test",
      password: "mock-password-only",
    });
    expect(auth.getSession).toHaveBeenCalledOnce();
    expect(auth.onAuthStateChange).toHaveBeenCalledOnce();
  });

  it("captures only the callback classification before SDK URL processing", async () => {
    const browser = window as unknown as {
      location: { origin: string; href: string };
    };
    browser.location.href =
      "https://storyquest.michaelwagdy4.workers.dev/login#error=access_denied&error_code=otp_expired";
    const { getInitialEmailConfirmationCallback, getSupabase } = await import(
      "./supabase"
    );

    const initialization = getSupabase();
    browser.location.href =
      "https://storyquest.michaelwagdy4.workers.dev/login";
    await initialization;

    expect(getInitialEmailConfirmationCallback()).toBe("expired");
  });
});
