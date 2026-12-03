// Authentication and authorisation.
//
// Replaces Manus OAuth + `server/_core/sdk.ts`. Identity comes from Supabase
// Auth: the SPA signs in with supabase-js, sends the access token as
// `Authorization: Bearer <jwt>`, and this module validates the token against
// GoTrue (`auth.getUser`) before loading the player's profile row.
//
// Why ask GoTrue instead of verifying locally? Supabase projects can rotate to
// asymmetric signing keys, and `getUser` is authoritative for revocation. The
// extra round trip is one request per tRPC call and is cached per request.

import type { Env } from "./env";
import { adminClient, unwrap } from "./supabase";

export type Role = "player" | "game_host" | "content_admin" | "super_admin";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  lastSignedIn: string | null;
};

export const ROLE_RANK: Record<Role, number> = {
  player: 0,
  game_host: 1,
  content_admin: 2,
  super_admin: 3,
};

/**
 * What each role may do. This table is the single source of truth: the tRPC
 * procedures are built from it, and the admin console shows it as the
 * permission matrix, so the matrix cannot drift from what is enforced.
 */
export const ROLE_CAPABILITIES = {
  play: ["player", "game_host", "content_admin", "super_admin"],
  manageContent: ["content_admin", "super_admin"],
  publishContent: ["super_admin"],
  hostRooms: ["game_host", "super_admin"],
  manageAllRooms: ["super_admin"],
  manageUsers: ["super_admin"],
  viewAuditLog: ["super_admin"],
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof ROLE_CAPABILITIES;

export function can(user: AuthUser | null, capability: Capability): boolean {
  return hasRole(user, ...ROLE_CAPABILITIES[capability]);
}

type ProfileRow = {
  id: string;
  display_name: string | null;
  email: string | null;
  role: Role;
  last_signed_in: string | null;
};

const BEARER_RE = /^Bearer\s+(.+)$/i;

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = BEARER_RE.exec(header.trim());
  return match ? match[1].trim() : null;
}

/**
 * Resolves the caller, or null for an anonymous visitor.
 *
 * A malformed/expired token is treated as anonymous rather than an error: the
 * SPA calls public procedures (join room, game state) with a stale token all the
 * time, and they must keep working for guests.
 */
export async function resolveUser(request: Request, env: Env): Promise<AuthUser | null> {
  const token = bearerToken(request);
  if (!token) return null;

  const client = adminClient(env);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) return null;

  const profile = await unwrap<ProfileRow | null>(
    client
      .from("profiles")
      .select("id, display_name, email, role, last_signed_in")
      .eq("id", data.user.id)
      .maybeSingle()
  );

  if (!profile) return null;

  return {
    id: profile.id,
    name: profile.display_name ?? data.user.email?.split("@")[0] ?? "لاعب إليورا",
    email: profile.email ?? data.user.email ?? "",
    role: profile.role,
    lastSignedIn: profile.last_signed_in,
  };
}

export function hasRole(user: AuthUser | null, ...allowed: Role[]): boolean {
  if (!user) return false;
  return allowed.includes(user.role);
}

export function canManageContent(user: AuthUser | null): boolean {
  return hasRole(user, "content_admin", "super_admin");
}

export function canManageRooms(user: AuthUser | null): boolean {
  return hasRole(user, "game_host", "super_admin");
}

/** Guest identity: the browser keeps a random token; only its hash is stored. */
export async function hashGuestSession(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}
