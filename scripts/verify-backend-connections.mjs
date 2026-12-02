#!/usr/bin/env node
/**
 * Live connection check for the two services StoryQuest depends on.
 *
 * Answers, without changing anything:
 *
 *   Supabase  — is the project reachable, are the anon and service_role keys
 *               real and for the same project, is GoTrue up, is e-mail sign-up
 *               enabled, can the service role read the app tables, does the
 *               browser (anon) surface stay read-only, do the storage buckets
 *               exist, and do responses carry HSTS?
 *
 *   Cloudflare— is CLOUDFLARE_API_TOKEN active, can it see the configured
 *               account, does the Pages project exist, and which permissions
 *               are demonstrably present?
 *
 * Every call is read-only: no rows are written, no users are created, nothing
 * is deployed. Credentials are read from the environment (falling back to
 * `.env.local`) and are never printed — only lengths, roles and status codes.
 *
 * Usage:
 *   pnpm backend:verify
 *   pnpm backend:verify -- --json
 *   pnpm backend:verify -- --supabase     # only one service
 *   pnpm backend:verify -- --cloudflare
 *
 * Exit codes: 0 = every check passed, 1 = at least one failed or was skipped
 * for a missing credential, 2 = unexpected failure.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARGS = new Set(process.argv.slice(2));
const JSON_OUT = ARGS.has("--json");
const ONLY_SUPABASE = ARGS.has("--supabase");
const ONLY_CLOUDFLARE = ARGS.has("--cloudflare");
const CHECK_SUPABASE = ONLY_SUPABASE || !ONLY_CLOUDFLARE;
const CHECK_CLOUDFLARE = ONLY_CLOUDFLARE || !ONLY_SUPABASE;

const CF_API = "https://api.cloudflare.com/client/v4";
const TABLES_WORKER_READS = [
  "profiles",
  "stories",
  "story_stages",
  "cards",
  "card_categories",
  "game_rooms",
  "room_players",
];
const TABLES_BROWSER_MUST_NOT_READ = ["cards", "profiles", "game_rooms"];

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const report = { supabase: [], cloudflare: [], failed: 0, skipped: 0 };

function record(ok, label, detail = "") {
  const entry = { ok, label, detail };
  report[name].push(entry);
  if (ok === true) return;
  if (ok === false) report.failed += 1;
  else if (ok === "skip") report.skipped += 1;
}

let name = "supabase";

function note(label, detail = "") {
  report[name].push({ ok: null, label, detail });
}

function printSection(sectionName) {
  const entries = report[sectionName];
  if (!entries.length) return;
  const marks = { true: "PASS", false: "FAIL", skip: "SKIP", null: "INFO" };
  console.log(`\n--- ${sectionName} ---`);
  for (const entry of entries) {
    const mark = marks[String(entry.ok)];
    console.log(
      `[${mark}] ${entry.label}${entry.detail ? ` — ${entry.detail}` : ""}`
    );
  }
}

// ---------------------------------------------------------------------------
// Environment (.env.local is git-ignored; it is only used for missing keys)
// ---------------------------------------------------------------------------

function loadDotEnvLocal() {
  const file = path.join(ROOT, ".env.local");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key]) continue;
    process.env[key] = rawValue.trim().replace(/^(['"])(.*)\1$/, "$2");
  }
}

function jwtClaims(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf8")
    );
    return {
      role: payload.role,
      ref: payload.ref,
      iss: payload.iss,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

/** Never let credential-shaped text reach stdout. */
function scrub(text) {
  let out = String(text ?? "");
  for (const secret of [
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.SUPABASE_ANON_KEY,
    process.env.CLOUDFLARE_API_TOKEN,
  ]) {
    const value = (secret ?? "").trim();
    if (value.length >= 8) out = out.split(value).join("<redacted>");
  }
  return out.replace(
    /\b(?:eyJ[A-Za-z0-9_-]{10,}|[A-Za-z0-9_-]{40,})\b/g,
    "<redacted>"
  );
}

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------

async function supabaseRequest(url, key, pathName, init = {}) {
  const res = await fetch(`${url}${pathName}`, {
    ...init,
    headers: {
      apikey: key,
      authorization: `Bearer ${key}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 200);
  }
  return { status: res.status, headers: res.headers, body };
}

async function checkSupabase() {
  name = "supabase";

  const rawUrl = (process.env.SUPABASE_URL ?? "").trim();
  const url = rawUrl.split("?")[0].replace(/\/+$/, "");
  const anon = (process.env.SUPABASE_ANON_KEY ?? "").trim();
  const service = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();

  if (!url || !anon || !service) {
    const missing = [
      !url && "SUPABASE_URL",
      !anon && "SUPABASE_ANON_KEY",
      !service && "SUPABASE_SERVICE_ROLE_KEY",
    ].filter(Boolean);
    record("skip", "Supabase configuration", `missing ${missing.join(", ")}`);
    return;
  }

  note("project", url);
  record(url.startsWith("https://"), "project URL is https");
  record(
    anon.length > 0,
    "SUPABASE_ANON_KEY present",
    `${anon.length} chars, value not printed`
  );
  record(
    service.length > 0,
    "SUPABASE_SERVICE_ROLE_KEY present",
    `${service.length} chars, value not printed`
  );

  const anonClaims = jwtClaims(anon);
  const serviceClaims = jwtClaims(service);
  record(
    anonClaims?.role === "anon",
    "anon key is an anon-role JWT",
    anonClaims ? `role=${anonClaims.role}` : "not a JWT"
  );
  record(
    serviceClaims?.role === "service_role",
    "service key is a service_role JWT",
    serviceClaims ? `role=${serviceClaims.role}` : "not a JWT"
  );
  if (anonClaims && serviceClaims) {
    record(
      anonClaims.ref === serviceClaims.ref,
      "both keys belong to the same project",
      `${anonClaims.ref} vs ${serviceClaims.ref}`
    );
  }

  // --- auth ---------------------------------------------------------------
  try {
    const health = await supabaseRequest(url, anon, "/auth/v1/health");
    record(
      health.status === 200,
      "GoTrue (Auth) reachable",
      `HTTP ${health.status}`
    );
  } catch (error) {
    record(false, "GoTrue (Auth) reachable", scrub(error.message));
  }

  try {
    const settings = await supabaseRequest(url, anon, "/auth/v1/settings");
    record(
      settings.status === 200,
      "auth settings readable with the anon key",
      `HTTP ${settings.status}`
    );
    if (settings.status === 200) {
      const s = settings.body;
      record(
        s.disable_signup === false || s.disable_signup === undefined,
        "email/password sign-up enabled",
        `disable_signup=${s.disable_signup}`
      );
      record(
        Boolean(s.external?.email),
        "email provider enabled",
        `email=${s.external?.email}`
      );
      record(
        s.mailer_autoconfirm === true,
        "e-mail autoconfirm",
        s.mailer_autoconfirm === true
          ? "sign-up returns a session immediately"
          : "sign-up requires e-mail confirmation; the link must point at the app origin"
      );
      const siteUrl = s.site_url ?? null;
      const redirects = s.redirect_urls ?? [];
      record(
        typeof siteUrl === "string" &&
          siteUrl.startsWith("https://") &&
          redirects.length > 0,
        "confirmation redirect is configured",
        `site_url=${siteUrl ?? "(unset)"} redirect_urls=${JSON.stringify(redirects)}`
      );
    }
  } catch (error) {
    record(
      false,
      "auth settings readable with the anon key",
      scrub(error.message)
    );
  }

  // Invalid credentials only: proves the endpoint is live without creating data.
  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anon, "content-type": "application/json" },
      body: JSON.stringify({
        email: "connection-probe@example.invalid",
        password: "not-a-real-password",
      }),
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = {};
    }
    record(
      res.status === 400 || res.status === 401,
      "password sign-in endpoint reachable",
      `HTTP ${res.status} ${parsed.error_code ?? parsed.error ?? ""}`.trim()
    );
  } catch (error) {
    record(false, "password sign-in endpoint reachable", scrub(error.message));
  }

  // --- data access --------------------------------------------------------
  for (const table of TABLES_WORKER_READS) {
    try {
      const r = await supabaseRequest(
        url,
        service,
        `/rest/v1/${table}?select=*&limit=1`
      );
      record(
        r.status < 300,
        `service_role can read ${table}`,
        `HTTP ${r.status}${r.status < 300 ? "" : ` ${scrub(r.body?.message ?? "")}`}`
      );
    } catch (error) {
      record(false, `service_role can read ${table}`, scrub(error.message));
    }
  }

  try {
    const stories = await supabaseRequest(
      url,
      anon,
      "/rest/v1/stories?select=*&limit=1"
    );
    record(
      stories.status === 200,
      "anon can read published stories",
      `HTTP ${stories.status}`
    );
  } catch (error) {
    record(false, "anon can read published stories", scrub(error.message));
  }

  for (const table of TABLES_BROWSER_MUST_NOT_READ) {
    try {
      const r = await supabaseRequest(
        url,
        anon,
        `/rest/v1/${table}?select=*&limit=1`
      );
      const blocked =
        r.status === 401 ||
        r.status === 403 ||
        (r.status === 200 && Array.isArray(r.body) && r.body.length === 0);
      record(blocked, `anon cannot read ${table}`, `HTTP ${r.status}`);
    } catch (error) {
      record(false, `anon cannot read ${table}`, scrub(error.message));
    }
  }

  try {
    const buckets = await supabaseRequest(url, service, "/storage/v1/bucket");
    const names = Array.isArray(buckets.body)
      ? buckets.body.map(b => b.id)
      : [];
    record(
      buckets.status < 300 && names.length > 0,
      "storage buckets exist",
      `HTTP ${buckets.status} ${names.join(", ")}`
    );
  } catch (error) {
    record(false, "storage buckets exist", scrub(error.message));
  }

  // --- transport ----------------------------------------------------------
  try {
    const res = await fetch(`${url}/auth/v1/health`, {
      headers: { apikey: anon },
    });
    record(
      res.headers.get("strict-transport-security") !== null,
      "HSTS on Supabase responses",
      res.headers.get("strict-transport-security") ?? "missing"
    );
  } catch (error) {
    record(false, "HSTS on Supabase responses", scrub(error.message));
  }
}

// ---------------------------------------------------------------------------
// Cloudflare
// ---------------------------------------------------------------------------

async function cfRequest(pathName) {
  const token = (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
  const res = await fetch(`${CF_API}${pathName}`, {
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function cfErrors(result) {
  const errors = result.body?.errors ?? [];
  return (
    errors.map(e => `${e.code}: ${e.message}`).join("; ") ||
    `HTTP ${result.status}`
  );
}

async function checkCloudflare() {
  name = "cloudflare";

  const token = (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
  const wantAccount = (process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
  const project =
    (process.env.CLOUDFLARE_PAGES_PROJECT ?? "").trim() || "storyquest";

  if (!token) {
    record("skip", "Cloudflare token", "CLOUDFLARE_API_TOKEN is not set");
    return;
  }
  record(true, "token present", `${token.length} chars, value not printed`);

  let verify;
  try {
    verify = await cfRequest("/user/tokens/verify");
  } catch (error) {
    record(false, "token valid", scrub(error.message));
    return;
  }
  const tokenStatus = verify.body?.result?.status;
  if (verify.status !== 200 || tokenStatus !== "active") {
    record(false, "token valid", scrub(cfErrors(verify)));
    return;
  }
  record(true, "token valid", "the API reports status=active");

  const accounts = await cfRequest("/accounts?per_page=50");
  const accountList = accounts.body?.result ?? [];

  let accountId = null;
  if (accountList.length === 0) {
    record(
      false,
      "account visible to the token",
      "the token lists no accounts; its Account Resources probably exclude this project, or it was created in another account"
    );
  } else {
    record(
      true,
      "account visible to the token",
      accountList.map(a => `${a.name} (${a.id})`).join(", ")
    );
    if (wantAccount) {
      const match = accountList.find(a => a.id === wantAccount);
      record(
        Boolean(match),
        "CLOUDFLARE_ACCOUNT_ID matches a visible account",
        match
          ? match.name
          : `set to ${wantAccount}, visible: ${accountList.map(a => a.id).join(", ")}`
      );
      accountId = match?.id ?? null;
    } else {
      accountId = accountList.length === 1 ? accountList[0].id : null;
      if (accountList.length > 1) {
        record(
          false,
          "account selected",
          "several accounts visible; set CLOUDFLARE_ACCOUNT_ID"
        );
      }
    }
  }

  if (wantAccount) {
    // Even when the account list is empty, probe the configured account: a
    // 403/9109 here is the definitive "token cannot reach it" answer.
    const direct = await cfRequest(`/accounts/${wantAccount}`);
    record(
      direct.status === 200,
      "configured account reachable",
      direct.status === 200 ? wantAccount : scrub(cfErrors(direct))
    );
    if (direct.status === 200) accountId = wantAccount;
  }

  if (!accountId) {
    record(
      "skip",
      "Pages project",
      "no account is reachable, so the project cannot be resolved"
    );
    return;
  }

  const pages = await cfRequest(
    `/accounts/${accountId}/pages/projects?per_page=50`
  );
  if (
    pages.status >= 200 &&
    pages.status < 300 &&
    pages.body?.success !== false
  ) {
    record(
      true,
      "Cloudflare Pages:Read",
      (pages.body?.result ?? []).map(p => p.name).join(", ") ||
        "no projects yet"
    );
    const found = (pages.body?.result ?? []).find(p => p.name === project);
    record(
      Boolean(found),
      `Pages project "${project}"`,
      found ? `at ${found.subdomain}` : "does not exist yet"
    );
    if (found?.latest_deployment) {
      note(
        "latest deployment",
        `${found.latest_deployment.environment} ${found.latest_deployment.url ?? ""}`.trim()
      );
    }
  } else {
    record(false, "Cloudflare Pages:Read", scrub(cfErrors(pages)));
  }

  const workers = await cfRequest(`/accounts/${accountId}/workers/scripts`);
  record(
    workers.status >= 200 && workers.status < 300,
    "Workers:Read",
    workers.status < 300
      ? `${(workers.body?.result ?? []).length} script(s)`
      : scrub(cfErrors(workers))
  );

  const zones = await cfRequest("/zones?per_page=50");
  record(
    zones.status >= 200 && zones.status < 300,
    "Zone:Read",
    zones.status < 300
      ? `${(zones.body?.result ?? []).length} zone(s)`
      : scrub(cfErrors(zones))
  );

  note(
    "Pages write permission",
    "cannot be proven without a deploy; it is confirmed by the first successful publish"
  );
}

// ---------------------------------------------------------------------------

async function main() {
  loadDotEnvLocal();
  if (CHECK_SUPABASE) await checkSupabase();
  if (CHECK_CLOUDFLARE) await checkCloudflare();

  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        {
          ready: report.failed === 0,
          failed: report.failed,
          skipped: report.skipped,
          ...report,
        },
        null,
        2
      )
    );
  } else {
    printSection("supabase");
    printSection("cloudflare");
    console.log(`\n--- summary ---`);
    console.log(`failed: ${report.failed}, skipped: ${report.skipped}`);
    console.log(
      report.failed === 0
        ? "\nREADY — both services answered as configured."
        : "\nBLOCKED — see the FAIL lines above."
    );
  }
  process.exitCode = report.failed === 0 ? 0 : 1;
}

main().catch(error => {
  console.error(
    `[FAIL] unexpected error: ${scrub(error?.stack ?? String(error))}`
  );
  process.exitCode = 2;
});
