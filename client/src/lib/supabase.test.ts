import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: createClientMock }));

type MockAuth = {
  signUp: ReturnType<typeof vi.fn>;
  resend: ReturnType<typeof vi.fn>;
  signInWithPassword: ReturnType<typeof vi.fn>;
  getSession: ReturnType<typeof vi.fn>;
  onAuthStateChange: ReturnType<typeof vi.fn>;
};

let auth: MockAuth;

function setBrowserOrigin(origin: string) {
  const browser = window as unknown as {
    location: { origin: string; href: string };
  };
  browser.location.origin = origin;
  browser.location.href = `${origin}/login`;
}

beforeEach(() => {
  vi.resetModules();
  createClientMock.mockReset();
  auth = {
    signUp: vi
      .fn()
      .mockResolvedValue({ error: null, data: { session: null, user: null } }),
    resend: vi.fn().mockResolvedValue({ error: null }),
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

describe("Supabase signup confirmation", () => {
  it("sends the production callback and keeps signup metadata", async () => {
    setBrowserOrigin("https://storyquest.michaelwagdy4.workers.dev");
    const { signUp } = await import("./supabase");

    await expect(
      signUp("player@example.test", "mock-password-only", "Player One")
    ).resolves.toEqual({
      confirmationRequired: true,
    });

    expect(auth.signUp).toHaveBeenCalledWith({
      email: "player@example.test",
      password: "mock-password-only",
      options: {
        emailRedirectTo: "https://storyquest.michaelwagdy4.workers.dev/login",
        data: { full_name: "Player One" },
      },
    });
  });

  it("uses the local origin for development signup", async () => {
    setBrowserOrigin("http://localhost:3000");
    const { signUp } = await import("./supabase");

    await signUp("player@example.test", "mock-password-only");

    expect(auth.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          emailRedirectTo: "http://localhost:3000/login",
          data: { full_name: "player" },
        }),
      })
    );
  });

  it("resends signup confirmation with the same environment-specific callback", async () => {
    setBrowserOrigin("http://localhost:3000");
    const { resendSignupConfirmation } = await import("./supabase");

    await expect(
      resendSignupConfirmation("player@example.test")
    ).resolves.toBeUndefined();

    expect(auth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "player@example.test",
      options: { emailRedirectTo: "http://localhost:3000/login" },
    });
  });

  it("propagates a mocked resend error for the UI to display", async () => {
    auth.resend.mockResolvedValueOnce({
      error: new Error("mock resend failure"),
    });
    const { resendSignupConfirmation } = await import("./supabase");

    await expect(
      resendSignupConfirmation("player@example.test")
    ).rejects.toThrow("mock resend failure");
  });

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
