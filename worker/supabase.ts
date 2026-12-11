// Server-side Supabase access for the Worker.
//
// The service-role key lives only here (a Worker secret). It is never returned
// to a browser, never bundled into the SPA and never written to the repo.
// `persistSession`/`autoRefresh` are disabled because a Worker is stateless.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { fetchWithFailureTag } from "./healthDiagnostics";

let cached: { url: string; client: SupabaseClient } | null = null;

export function adminClient(env: Env): SupabaseClient {
  if (cached && cached.url === env.SUPABASE_URL) return cached.client;
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: fetchWithFailureTag,
      headers: { "x-application-name": "storyquest-worker" },
    },
  });
  cached = { url: env.SUPABASE_URL, client };
  return client;
}

/** Same client, typed loosely: PostgREST rows are validated by the DTO mappers. */
export type Db = SupabaseClient;

export class DbError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "DbError";
    this.code = code;
  }
}

/**
 * PostgREST/RPC failures carry `message` and `code`. SQL functions in this
 * project raise `P0001` with a `CODE: human message` prefix so the Worker can
 * map them to tRPC codes without parsing prose.
 */
export function toDbError(error: unknown, fallbackCode = "DB_ERROR"): DbError {
  if (error instanceof DbError) return error;
  const candidate = error as { message?: string; code?: string; details?: string } | null;
  const message = candidate?.message ?? "Database request failed";
  const match = /^([A-Z][A-Z0-9_]{2,40}):\s*(.*)$/.exec(message);
  if (match) return new DbError(match[1], match[2]);
  return new DbError(candidate?.code ?? fallbackCode, message);
}

/**
 * The code and text of an error the game itself raised (`CODE: message`, from
 * sq_raise), which are safe to show a player. Anything else (a missing
 * function, a permission or constraint error) is internal and returns null.
 */
export function appErrorOf(error: unknown): { code: string; message: string } | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return null;
  const match = /^([A-Z][A-Z0-9_]{2,40}):\s*(.*)$/.exec(message);
  return match ? { code: match[1], message: match[2] } : null;
}

/** Unwraps `{ data, error }`, turning an error into a throwable DbError. */
export async function unwrap<T>(promise: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> {
  const { data, error } = await promise;
  if (error) throw toDbError(error);
  return data as T;
}
