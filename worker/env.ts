// Cloudflare Worker environment bindings for the StoryQuest API.
//
// Secrets are provided by `wrangler secret put` (production) or `.dev.vars`
// (local). Deliberately platform-agnostic types: this module is imported by the
// browser-side type graph too (through the tRPC router type), so it must not
// depend on Workers-only globals.

export type AssetsBinding = {
  fetch(input: Request): Promise<Response>;
};

export type RoomCoordinatorBinding = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: Request): Promise<Response> };
};

export type Env = {
  /** https://<ref>.supabase.co */
  SUPABASE_URL: string;
  /** Service role key. Server-only: bypasses RLS. Never sent to a browser. */
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** Publishable anon key, returned by /api/config.js for Supabase Auth/Realtime. */
  SUPABASE_ANON_KEY: string;
  /** Static asset binding for the SPA. */
  ASSETS: AssetsBinding;
  /** Authoritative per-room coordinator. */
  ROOM_COORDINATOR: RoomCoordinatorBinding;
  /** Public origin of this deployment. */
  APP_ORIGIN?: string;
  ENVIRONMENT?: string;
  /**
   * Test-only overrides for the automatic-closure timers (milliseconds).
   * Ignored unless ENVIRONMENT is "test" (see lifecycleTimings).
   */
  ROOM_EMPTY_GRACE_MS?: string;
  ROOM_INACTIVITY_CLOSE_MS?: string;
};

export type PublicConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  realtimePath: string;
};

export function publicConfig(env: Env): PublicConfig {
  return {
    supabaseUrl: env.SUPABASE_URL,
    supabaseAnonKey: env.SUPABASE_ANON_KEY,
    realtimePath: "/api/ws/room",
  };
}

/** Fails fast with a readable message instead of a cryptic 500 on first query. */
export function assertConfigured(env: Env): void {
  const missing = (["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"] as const).filter(
    key => !env[key]
  );
  if (missing.length) {
    throw new Error(`Worker is missing bindings: ${missing.join(", ")}`);
  }
}
