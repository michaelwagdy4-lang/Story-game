import { describe, expect, it } from "vitest";
import { appRouter } from "./router";
import { JoinRateLimiter } from "./joinRateLimit";
import { trpcPathNeedsUser } from "./trpcPaths";
import { FakeSupabase, type Tables } from "./testing/fake-supabase";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function tables(): Tables {
  return {
    profiles: [{ id: ADMIN, display_name: "Admin", email: "admin@example.test", role: "super_admin" }],
    role_requests: [],
    audit_events: [],
  };
}

/** A caller with no session, as on the sign-up screen. */
function guest(fake: FakeSupabase, limiter = new JoinRateLimiter({ maxAttemptsPerWindow: 20, windowMs: 3_600_000 })) {
  return appRouter.createCaller({ db: fake as never, user: null, clientIp: "203.0.113.7", signupRateLimiter: limiter });
}

const admin = (fake: FakeSupabase) =>
  appRouter.createCaller({
    db: fake as never,
    user: { id: ADMIN, name: "Admin", email: "admin@example.test", role: "super_admin", lastSignedIn: null },
  });

describe("self-service sign-up without e-mail", () => {
  it("creates a confirmed player account that can sign in at once, marked as self-registered", async () => {
    const fake = new FakeSupabase(tables());
    await expect(
      guest(fake).auth.register({ email: "New.Player@Example.test", password: "long-enough", name: "New Player" })
    ).resolves.toEqual({ success: true });

    expect(fake.authUsers).toHaveLength(1);
    const account = fake.authUsers[0];
    expect(account).toMatchObject({ email: "new.player@example.test", appMetadata: { self_registered: true } });
    // Confirmed on creation, so no confirmation mail (and no SMTP) is needed.
    expect(account.emailConfirmedAt).toBeTruthy();
    expect(account.userMetadata).toEqual({ full_name: "New Player" });

    const profile = fake.tables.profiles.find(row => row.id === account.id);
    expect(profile).toMatchObject({ email: "new.player@example.test", display_name: "New Player" });
    // The role is never written: the column default (player) applies.
    expect(profile?.role ?? "player").toBe("player");
    expect(fake.tables.role_requests).toHaveLength(0);
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "user.self_registered", entity_id: account.id });
    expect(JSON.stringify(fake.tables.audit_events)).not.toContain("long-enough");
  });

  it("never grants a staff role: a supervisor wish only files a request for a super admin", async () => {
    const fake = new FakeSupabase(tables());
    await guest(fake).auth.register({ email: "host@example.test", password: "long-enough", requestSupervisor: true });
    const account = fake.authUsers[0];
    expect(account.userMetadata).toEqual({ full_name: "host", requested_role: "game_host" });
    expect(fake.tables.profiles.find(row => row.id === account.id)?.role ?? "player").toBe("player");
    expect(fake.tables.role_requests).toEqual([
      expect.objectContaining({ user_id: account.id, requested_role: "game_host", status: "pending" }),
    ]);

    // Unknown keys (such as a role) are not part of the input and are dropped.
    await guest(fake).auth.register({
      email: "sneaky@example.test",
      password: "long-enough",
      ...({ role: "super_admin" } as object),
    } as never);
    const sneaky = fake.authUsers.find(user => user.email === "sneaky@example.test")!;
    expect(fake.tables.profiles.find(row => row.id === sneaky.id)?.role ?? "player").toBe("player");
    expect(JSON.stringify(sneaky)).not.toContain("super_admin");
  });

  it("keeps the role of a profile the auth trigger already made", async () => {
    const fake = new FakeSupabase(tables());
    const createUser = fake.auth.admin.createUser;
    fake.auth.admin.createUser = async input => {
      const result = await createUser(input);
      // What the database trigger does: insert the profile with the default role.
      if (result.data.user) fake.tables.profiles.push({ id: result.data.user.id, email: input.email, display_name: null, role: "player" });
      return result;
    };
    await guest(fake).auth.register({ email: "p@example.test", password: "long-enough", name: "P" });
    const rows = fake.tables.profiles.filter(row => row.email === "p@example.test");
    expect(rows).toEqual([expect.objectContaining({ role: "player", display_name: "P" })]);
  });

  it("answers EMAIL_TAKEN for an address that already has an account, and changes nothing", async () => {
    const fake = new FakeSupabase(tables());
    fake.authUsers.push({ id: ADMIN, email: "admin@example.test", password: "admin-secret" });
    await expect(
      guest(fake).auth.register({ email: "admin@example.test", password: "attacker-pass" })
    ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/^EMAIL_TAKEN:/) });
    expect(fake.authUsers).toEqual([{ id: ADMIN, email: "admin@example.test", password: "admin-secret" }]);
    expect(fake.tables.profiles.find(row => row.id === ADMIN)?.role).toBe("super_admin");
  });

  it("rejects weak passwords and malformed addresses before touching auth", async () => {
    const fake = new FakeSupabase(tables());
    await expect(guest(fake).auth.register({ email: "x@example.test", password: "short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(guest(fake).auth.register({ email: "not-an-email", password: "long-enough" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.authUsers).toEqual([]);
  });

  it("limits sign-ups per client address", async () => {
    const fake = new FakeSupabase(tables());
    const limiter = new JoinRateLimiter({ maxAttemptsPerWindow: 2, windowMs: 3_600_000 });
    await guest(fake, limiter).auth.register({ email: "a@example.test", password: "long-enough" });
    await guest(fake, limiter).auth.register({ email: "b@example.test", password: "long-enough" });
    await expect(
      guest(fake, limiter).auth.register({ email: "c@example.test", password: "long-enough" })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(fake.authUsers.map(user => user.email)).toEqual(["a@example.test", "b@example.test"]);
  });

  it("removes the login again when the profile cannot be saved", async () => {
    const fake = new FakeSupabase(tables());
    const from = fake.from.bind(fake);
    fake.from = ((table: string) => {
      const builder = from(table);
      if (table === "profiles") {
        const failed = { data: null, error: { message: "profile write failed", code: "XX000" } };
        builder.insert = () => Promise.resolve(failed) as never;
      }
      return builder;
    }) as typeof fake.from;
    await expect(guest(fake).auth.register({ email: "half@example.test", password: "long-enough" })).rejects.toBeTruthy();
    expect(fake.authUsers).toEqual([]);
  });

  it("does not resolve a session for the sign-up call", () => {
    expect(trpcPathNeedsUser("/api/trpc/auth.register")).toBe(false);
    expect(trpcPathNeedsUser("/api/trpc/auth.register,auth.me")).toBe(true);
  });

  it("shows a self-registered applicant as not verified to the admin", async () => {
    const fake = new FakeSupabase(tables());
    await guest(fake).auth.register({ email: "applicant@example.test", password: "long-enough", requestSupervisor: true });
    const result = await admin(fake).users.requests();
    expect(result.requests).toEqual([expect.objectContaining({ email: "applicant@example.test", emailConfirmed: false })]);
  });

  it("activates an account stuck waiting for a confirmation mail when an admin sets its password", async () => {
    const fake = new FakeSupabase(tables());
    const STUCK = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    fake.tables.profiles.push({ id: STUCK, display_name: "Stuck", email: "stuck@example.test", role: "player" });
    fake.authUsers.push({ id: STUCK, email: "stuck@example.test", password: "old", emailConfirmedAt: null });
    await admin(fake).users.setPassword({ userId: STUCK, password: "handed-over" });
    expect(fake.authUsers.find(user => user.id === STUCK)).toMatchObject({ password: "handed-over" });
    expect(fake.authUsers.find(user => user.id === STUCK)?.emailConfirmedAt).toBeTruthy();
    expect(fake.tables.profiles.find(row => row.id === STUCK)?.role).toBe("player");
  });
});
