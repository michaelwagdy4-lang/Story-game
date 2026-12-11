// Client-side auth, replacing Manus OAuth.
//
// Identity is Supabase Auth. The access token is attached to every tRPC request
// by `main.tsx`; the Worker validates it with GoTrue and loads the profile.
//
// Runtime values (project URL + publishable anon key) come from the same-origin
// `/api/config` endpoint, so nothing is baked into the bundle and the anon key
// is never committed.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  getEmailConfirmationRedirect,
  inspectEmailConfirmationCallback,
  type EmailConfirmationCallback,
} from "./emailConfirmation";
import { tr } from "./uiText";

export type RuntimeConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  realtimePath: string;
};

let configPromise: Promise<RuntimeConfig> | null = null;
let clientPromise: Promise<SupabaseClient | null> | null = null;
let initialEmailConfirmationCallback: EmailConfirmationCallback = "none";
let accessToken: string | null = null;
const listeners = new Set<(token: string | null) => void>();

export async function loadConfig(): Promise<RuntimeConfig> {
  if (!configPromise) {
    configPromise = fetch("/api/config", {
      headers: { accept: "application/json" },
    })
      .then(async response => {
        if (!response.ok)
          throw new Error(`Auth is not configured (${response.status})`);
        return (await response.json()) as RuntimeConfig;
      })
      .catch(error => {
        configPromise = null;
        throw error;
      });
  }
  return configPromise;
}

export async function getSupabase(): Promise<SupabaseClient | null> {
  if (!clientPromise) {
    // Snapshot only a classification before Supabase processes or cleans the URL.
    initialEmailConfirmationCallback =
      typeof window === "undefined"
        ? "none"
        : inspectEmailConfirmationCallback(window.location.href);
    clientPromise = loadConfig()
      .then(config =>
        createClient(config.supabaseUrl, config.supabaseAnonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
          },
        })
      )
      .catch(() => null);
  }
  return clientPromise;
}

/** Callback classification captured before Supabase's automatic URL handling. */
export function getInitialEmailConfirmationCallback(): EmailConfirmationCallback {
  return initialEmailConfirmationCallback;
}

/** Current access token, or null. Synchronous: used by the tRPC link. */
export function currentAccessToken(): string | null {
  return accessToken;
}

function setToken(token: string | null) {
  accessToken = token;
  for (const listener of listeners) listener(token);
}

export function onTokenChange(
  listener: (token: string | null) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads the stored session and subscribes to changes. Safe to call twice. */
let primed = false;
export async function primeAuth(): Promise<void> {
  const client = await getSupabase();
  if (!client) return;
  const { data } = await client.auth.getSession();
  setToken(data.session?.access_token ?? null);
  if (primed) return;
  primed = true;
  client.auth.onAuthStateChange((_event, session) => {
    setToken(session?.access_token ?? null);
  });
}

export async function signIn(email: string, password: string) {
  const client = await getSupabase();
  if (!client) throw new Error(tr("لم يتم إعداد المصادقة على هذا النشر."));
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await primeAuth();
}

/**
 * Changes the signed-in user's password. The current password is checked
 * first (a fresh sign-in), so an unlocked, unattended device cannot be used
 * to take over the account. Throws `Error("WRONG_CURRENT_PASSWORD")` when it
 * does not match.
 */
export async function changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
  const client = await getSupabase();
  if (!client) throw new Error(tr("لم يتم إعداد المصادقة على هذا النشر."));
  const { data } = await client.auth.getUser();
  const email = data.user?.email;
  if (!email) throw new Error("NOT_SIGNED_IN");
  const check = await client.auth.signInWithPassword({ email, password: currentPassword });
  if (check.error) throw new Error("WRONG_CURRENT_PASSWORD");
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw error;
  // Other phones and browsers signed in with the old password are signed
  // out; this device stays signed in. A failure here must not undo the change.
  await client.auth.signOut({ scope: "others" }).catch(() => undefined);
  await primeAuth();
}

export async function signUp(
  email: string,
  password: string,
  displayName?: string,
  /** Ask a super admin to make this account a supervisor (game host). */
  requestSupervisor = false
): Promise<{ confirmationRequired: boolean }> {
  const client = await getSupabase();
  if (!client) throw new Error(tr("لم يتم إعداد المصادقة على هذا النشر."));
  const { error, data } = await client.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: getEmailConfirmationRedirect(window.location.origin),
      data: {
        full_name: displayName ?? email.split("@")[0],
        // Only a request: the database records it and a super admin decides.
        ...(requestSupervisor ? { requested_role: "game_host" } : {}),
      },
    },
  });
  if (error) throw error;
  // A project with e-mail confirmation enabled returns a user but no session.
  if (!data.session) return { confirmationRequired: true };
  await primeAuth();
  return { confirmationRequired: false };
}

export async function resendSignupConfirmation(email: string): Promise<void> {
  const client = await getSupabase();
  if (!client) throw new Error(tr("لم يتم إعداد المصادقة على هذا النشر."));
  const { error } = await client.auth.resend({
    type: "signup",
    email,
    options: {
      emailRedirectTo: getEmailConfirmationRedirect(window.location.origin),
    },
  });
  if (error) throw error;
}

export async function signOut() {
  const client = await getSupabase();
  if (!client) return;
  await client.auth.signOut();
  setToken(null);
}
