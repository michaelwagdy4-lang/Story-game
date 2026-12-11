import { describe, expect, it } from "vitest";
import { appRouter } from "./router";
import { isMissingTable } from "./repo";
import { FakeSupabase, type Tables } from "./testing/fake-supabase";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const APPLICANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EDITOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function tables(): Tables {
  return {
    profiles: [
      { id: ADMIN, display_name: "Admin", email: "admin@example.test", role: "super_admin" },
      { id: APPLICANT, display_name: "Mahmoud", email: "mahmoud@example.test", role: "player" },
      { id: EDITOR, display_name: "Editor", email: "editor@example.test", role: "content_admin" },
    ],
    role_requests: [
      { id: 1, user_id: APPLICANT, requested_role: "game_host", status: "pending", granted_role: null, decided_by: null, decided_at: null, created_at: "2026-12-11T09:00:00.000Z" },
      { id: 2, user_id: EDITOR, requested_role: "game_host", status: "pending", granted_role: null, decided_by: null, decided_at: null, created_at: "2026-12-11T09:05:00.000Z" },
    ],
    audit_events: [],
  };
}

function fakeWithAccounts() {
  const fake = new FakeSupabase(tables());
  // The applicant never received the confirmation mail.
  fake.authUsers.push({ id: APPLICANT, email: "mahmoud@example.test", password: "x", emailConfirmedAt: null });
  fake.authUsers.push({ id: EDITOR, email: "editor@example.test", password: "x", emailConfirmedAt: "2026-12-01T00:00:00.000Z" });
  return fake;
}

const as = (fake: FakeSupabase, id: string, role: "player" | "game_host" | "content_admin" | "super_admin") =>
  appRouter.createCaller({ db: fake as never, user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null } });

describe("supervisor requests", () => {
  it("lists pending requests for a super admin, with whether the e-mail is confirmed", async () => {
    const fake = fakeWithAccounts();
    const result = await as(fake, ADMIN, "super_admin").users.requests();
    expect(result.available).toBe(true);
    expect(result.requests.map(request => [request.name, request.emailConfirmed, request.currentRole])).toEqual([
      ["Mahmoud", false, "player"],
      ["Editor", true, "content_admin"],
    ]);
  });

  it("is for user administrators only", async () => {
    const fake = fakeWithAccounts();
    await expect(as(fake, EDITOR, "content_admin").users.requests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(fake, EDITOR, "content_admin").users.decideRequest({ requestId: 1, decision: "approve" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(fake, APPLICANT, "player").users.requests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.tables.profiles.find(row => row.id === APPLICANT)?.role).toBe("player");
  });

  it("approves with the chosen role, confirms the e-mail so they can sign in, and records it", async () => {
    const fake = fakeWithAccounts();
    const result = await as(fake, ADMIN, "super_admin").users.decideRequest({
      requestId: 1,
      decision: "approve",
      role: "content_admin",
    });
    expect(result).toMatchObject({ status: "approved", role: "content_admin", emailConfirmed: true });
    expect(fake.tables.profiles.find(row => row.id === APPLICANT)?.role).toBe("content_admin");
    expect(fake.tables.role_requests[0]).toMatchObject({ status: "approved", granted_role: "content_admin", decided_by: ADMIN });
    expect(fake.authUsers.find(user => user.id === APPLICANT)?.emailConfirmedAt).toBeTruthy();
    expect(fake.tables.audit_events.at(-1)).toMatchObject({
      action: "user.role_request_approved",
      entity_id: APPLICANT,
      metadata: { from: "player", to: "content_admin" },
    });
    // Decided once only.
    await expect(
      as(fake, ADMIN, "super_admin").users.decideRequest({ requestId: 1, decision: "reject" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("never lowers an existing staff role through a request", async () => {
    const fake = fakeWithAccounts();
    const result = await as(fake, ADMIN, "super_admin").users.decideRequest({ requestId: 2, decision: "approve", role: "game_host" });
    expect(result).toMatchObject({ status: "approved", role: "content_admin" });
    expect(fake.tables.profiles.find(row => row.id === EDITOR)?.role).toBe("content_admin");
  });

  it("rejects without changing the role or confirming the e-mail", async () => {
    const fake = fakeWithAccounts();
    await as(fake, ADMIN, "super_admin").users.decideRequest({ requestId: 1, decision: "reject" });
    expect(fake.tables.profiles.find(row => row.id === APPLICANT)?.role).toBe("player");
    expect(fake.tables.role_requests[0]).toMatchObject({ status: "rejected", granted_role: null });
    expect(fake.authUsers.find(user => user.id === APPLICANT)?.emailConfirmedAt).toBeNull();
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "user.role_request_rejected" });
  });

  it("lets a signed-in player ask, shows them where it stands, and keeps one request pending", async () => {
    const fake = fakeWithAccounts();
    fake.tables.role_requests = [];
    const player = as(fake, APPLICANT, "player");
    await expect(player.foundation.requestSupervisor()).resolves.toMatchObject({ status: "pending" });
    await expect(player.foundation.requestSupervisor()).resolves.toMatchObject({ status: "pending" });
    expect(fake.tables.role_requests).toHaveLength(1);
    expect((await player.foundation.bootstrap()).roleRequest).toMatchObject({ status: "pending" });
    // Staff do not ask.
    await expect(as(fake, EDITOR, "content_admin").foundation.requestSupervisor()).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("waits a day after a rejection before a new request", async () => {
    const fake = fakeWithAccounts();
    fake.tables.role_requests = [
      { id: 7, user_id: APPLICANT, requested_role: "game_host", status: "rejected", granted_role: null, decided_by: ADMIN, decided_at: new Date().toISOString(), created_at: new Date().toISOString() },
    ];
    await expect(as(fake, APPLICANT, "player").foundation.requestSupervisor()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });

  it("offers players the request only once requests are installed", async () => {
    const installed = fakeWithAccounts();
    installed.tables.role_requests = [];
    expect((await as(installed, APPLICANT, "player").foundation.bootstrap()).supervisorRequests).toBe(true);
    expect((await as(installed, EDITOR, "content_admin").foundation.bootstrap()).supervisorRequests).toBe(false);

    // Before the migration: PostgREST answers PGRST205 for the table.
    const before = fakeWithAccounts();
    const from = before.from.bind(before);
    Object.assign(before, {
      from: (table: string) => {
        if (table !== "role_requests") return from(table);
        const missing: Record<string, unknown> = {
          then: (resolve: (value: unknown) => unknown) =>
            resolve({ data: null, error: { code: "PGRST205", message: "Could not find the table 'public.role_requests'" } }),
        };
        for (const method of ["select", "eq", "order", "limit", "insert", "update", "in"]) missing[method] = () => missing;
        return missing;
      },
    });
    const bootstrap = await as(before, APPLICANT, "player").foundation.bootstrap();
    expect(bootstrap.supervisorRequests).toBe(false);
    expect(bootstrap.roleRequest).toBeNull();
  });

  it("recognises the table as missing before the migration is applied", () => {
    expect(isMissingTable({ code: "PGRST205", message: "Could not find the table 'public.role_requests' in the schema cache" })).toBe(true);
    expect(isMissingTable({ code: "42P01", message: 'relation "public.role_requests" does not exist' })).toBe(true);
    expect(isMissingTable({ code: "23505", message: "duplicate key" })).toBe(false);
  });
});
