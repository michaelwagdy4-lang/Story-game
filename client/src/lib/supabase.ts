// Client-side auth, replacing Manus OAuth.
//
// Identity is Supabase Auth. The access token is attached to every tRPC request
// by `main.tsx`; the Worker validates it with GoTrue and loads the profile.
//
// Runtime values (project URL + publishable anon key) come from the same-origin
// `/api/config` endpoint, so nothing is baked into the bundle and the anon key
// is never committed.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type RuntimeConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  realtimePath: string;
};

let configPromise: Promise<RuntimeConfig> | null = null;
let clientPromise: Promise<SupabaseClient | null> | null = null;
let accessToken: string | null = null;
const listeners = new Set<(token: string | null) => void>();

export async function loadConfig(): Promise<RuntimeConfig> {
  if (!configPromise) {
    configPromise = fetch("/api/config", { headers: { accept: "application/json" } })
      .then(async response => {
        if (!response.ok) throw new Error(`Auth is not configured (${response.status})`);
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
    clientPromise = loadConfig()
      .then(config =>
        createClient(config.supabaseUrl, config.supabaseAnonKey, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
        })
      )
      .catch(() => null);
  }
  return clientPromise;
}

/** Current access token, or null. Synchronous: used by the tRPC link. */
export function currentAccessToken(): string | null {
  return accessToken;
}

function setToken(token: string | null) {
  accessToken = token;
  for (const listener of listeners) listener(token);
}

export function onTokenChange(listener: (token: string | null) => void): () => void {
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
  if (!client) throw new Error("لم يتم إعداد المصادقة على هذا النشر.");
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await primeAuth();
}

export async function signUp(email: string, password: string, displayName?: string) {
  const client = await getSupabase();
  if (!client) throw new Error("لم يتم إعداد المصادقة على هذا النشر.");
  // Without an explicit redirect the confirmation link uses the project's
  // Site URL, which is unset on a fresh project, so the user lands on
  // localhost and the account is never confirmed.
  const emailRedirectTo = `${window.location.origin}/login`;
  const { error, data } = await client.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: displayName ?? email.split("@")[0] },
      emailRedirectTo,
    },
  });
  if (error) throw error;
  // A project with e-mail confirmation enabled returns a user but no session.
  if (!data.session) throw new Error("تم إنشاء الحساب. أكّد بريدك الإلكتروني ثم سجّل الدخول.");
  await primeAuth();
}

export async function signOut() {
  const client = await getSupabase();
  if (!client) return;
  await client.auth.signOut();
  setToken(null);
}
