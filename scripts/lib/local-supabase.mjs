// A local stand-in for the two Supabase surfaces the app talks to, backed by a
// real PostgreSQL (PGlite) with the project's real migrations applied:
//
//   /rest/v1/*   PostgREST: table reads/writes + `/rpc/<fn>` calls
//   /auth/v1/*   GoTrue: password sign-in, token introspection, sign-out
//
// Why this exists: `scripts/verify-realtime.mjs` and the browser acceptance run
// must exercise the real Worker → tRPC router → SQL function → notify path
// without Supabase credentials. Only the HTTP wire format of Supabase is
// emulated here; the schema, RLS helpers, triggers and every `sq_*` gameplay
// function are the real migrations, so scoring, idempotency and answer
// projection are decided by PostgreSQL exactly as in production.
//
// It is NOT a production server: no RLS enforcement (it runs as the owner, like
// the service role), no JWT signing, no realtime publication. Those are covered
// by `scripts/verify-supabase-schema.mjs` against the same migrations.

import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

export const SUPABASE_STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema if not exists auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb,
  raw_app_meta_data jsonb default '{}'::jsonb
);
create function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

create schema if not exists storage;
create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid
);
create function storage.foldername(name text) returns text[]
language sql immutable as $$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)];
$$;
alter table storage.objects enable row level security;
grant usage on schema storage, auth to anon, authenticated;
grant all on storage.objects, storage.buckets to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
`;

/** Foreign-key relations the Worker embeds through `select=...,rel(...)`. */
const RELATIONS = {
  game_rooms: { stories: { table: "stories", fk: "story_id" } },
  team_stage_progress: { story_stages: { table: "story_stages", fk: "stage_id" } },
  card_claims: { cards: { table: "cards", fk: "card_id" } },
  stage_puzzle_configs: { story_stages: { table: "story_stages", fk: "stage_id" } },
  cards: { story_stages: { table: "story_stages", fk: "stage_id" } },
  accepted_stage_cards: { cards: { table: "cards", fk: "card_id" } },
};

const json = value => JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? Number(item) : item));

function splitTopLevel(input) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const character of input) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim()) parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}

function parseFilters(url, columnTypes, { skipDotted = false } = {}) {
  const clauses = [];
  const params = [];
  for (const [key, raw] of url.searchParams) {
    if (["select", "order", "limit", "offset", "columns", "on_conflict"].includes(key)) continue;
    // `relation.column=eq.x` filters the embedded resource, not the base row.
    if (skipDotted && key.includes(".")) continue;
    // `or=(a.ilike.*x*,b.ilike.*x*)`: only the case-insensitive substring
    // search and `a.eq.x` equality shapes the Worker sends are supported.
    if (key === "or") {
      const alternatives = splitTopLevel(raw.replace(/^\(|\)$/g, "")).map(part => {
        const equal = /^([a-z_]+)\.eq\.(.*)$/s.exec(part);
        if (equal) {
          params.push(equal[2]);
          return `"${equal[1]}"::text = $${params.length}`;
        }
        const alternative = /^([a-z_]+)\.ilike\.(.*)$/s.exec(part);
        if (!alternative) throw new Error(`local-supabase: unsupported or() filter ${part}`);
        params.push(alternative[2].replace(/\*/g, "%"));
        return `"${alternative[1]}" ilike $${params.length}`;
      });
      clauses.push(`(${alternatives.join(" or ")})`);
      continue;
    }
    const match = /^(eq|neq|gt|gte|lt|lte|in|is)\.(.*)$/s.exec(raw);
    if (!match) continue;
    const [, operator, rawValue] = match;
    const column = `"${key}"`;
    if (operator === "is") {
      if (rawValue === "null") clauses.push(`${column} is null`);
      else clauses.push(`${column} is ${rawValue === "true" ? "true" : "false"}`);
      continue;
    }
    if (operator === "in") {
      const values = rawValue.replace(/^\(|\)$/g, "").split(",").map(value => value.trim());
      params.push(values);
      clauses.push(`${column} = any($${params.length})`);
      continue;
    }
    // PostgREST sends every filter as text; bind real numbers and booleans so
    // PGlite does not reject typed parameters such as `is_active = 'true'`.
    const value = columnTypes.numeric?.has(key) && /^-?\d+$/.test(rawValue)
      ? Number(rawValue)
      : columnTypes.boolean?.has(key)
        ? rawValue === "true"
        : rawValue;
    const sqlOperator = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[operator];
    params.push(value);
    clauses.push(`${column} ${sqlOperator} $${params.length}`);
  }
  return { clauses, params };
}

function parseOrder(order) {
  if (!order) return "";
  const [rawColumn, ...modifiers] = order.split(".");
  const column = `"${rawColumn}"`;
  const direction = modifiers.includes("desc") ? "desc" : "asc";
  const nulls = modifiers.includes("nullsfirst") ? " nulls first" : modifiers.includes("nullslast") ? " nulls last" : "";
  return ` order by ${column} ${direction}${nulls}`;
}

/**
 * Boots PGlite, applies the stubs + every migration, and serves PostgREST and
 * GoTrue compatible endpoints on an ephemeral port.
 *
 * `users` is a map of email → { password, role, displayName } used by the
 * GoTrue stand-in; the same rows are inserted into auth.users/profiles so the
 * Worker's `resolveUser` sees a real profile.
 */
export async function startLocalSupabase({ root, users = {}, log = () => {}, database = null } = {}) {
  // `database`: a real PostgreSQL server (scripts/lib/local-postgres.mjs) for
  // the load test's staging mode; PGlite otherwise.
  const db = database ?? (await PGlite.create());
  await db.exec(SUPABASE_STUBS);
  try {
    await db.exec("create publication supabase_realtime");
  } catch {
    // PGlite builds without logical replication; the rest of the schema still applies.
  }
  const migrationsDir = path.join(root, "supabase", "migrations");
  const files = (await readdir(migrationsDir)).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) {
    await db.exec(await readFile(path.join(migrationsDir, file), "utf8"));
  }

  // Seed identities first, so profiles exist before anything references them.
  const tokens = new Map();
  for (const [email, account] of Object.entries(users)) {
    const inserted = await db.query(
      "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
      [email, JSON.stringify({ full_name: account.displayName ?? email.split("@")[0] })]
    );
    const id = inserted.rows[0].id;
    if (account.role && account.role !== "player") {
      await db.query("update public.profiles set role = $1::public.user_role where id = $2", [account.role, id]);
    }
    account.id = id;
    tokens.set(`test-token-${id}`, { id, email });
  }

  const columnsCache = new Map();
  const numericColumns = new Map();
  const booleanColumns = new Map();
  async function columnsFor(table) {
    if (columnsCache.has(table)) return columnsCache.get(table);
    const result = await db.query(
      `select column_name, data_type from information_schema.columns
        where table_schema = 'public' and table_name = $1 order by ordinal_position`,
      [table]
    );
    columnsCache.set(table, result.rows.map(row => row.column_name));
    numericColumns.set(
      table,
      new Set(
        result.rows
          .filter(row => ["bigint", "integer", "smallint", "numeric"].includes(row.data_type))
          .map(row => row.column_name)
      )
    );
    booleanColumns.set(
      table,
      new Set(
        result.rows.filter(row => row.data_type === "boolean").map(row => row.column_name)
      )
    );
    return columnsCache.get(table);
  }

  /** Records when the last mutating statement finished committing. */
  let lastCommitAt = null;

  async function selectTable(table, url, single) {
    const numeric = numericColumns.get(table) ?? new Set();
    const select = url.searchParams.get("select") ?? "*";
    const parts = splitTopLevel(select);
    const embeds = [];
    let baseColumns = [];
    for (const part of parts) {
      const embed = /^([a-z_]+)(!inner|!left)?\((.*)\)$/i.exec(part);
      if (embed) embeds.push({ name: embed[1], inner: embed[2] === "!inner", columns: embed[3] });
      else if (part === "*") baseColumns = ["*"];
      else baseColumns.push(part);
    }

    const { clauses, params } = parseFilters(
      url,
      { numeric, boolean: booleanColumns.get(table) ?? new Set() },
      { skipDotted: true }
    );
    const where = clauses.length ? ` where ${clauses.join(" and ")}` : "";
    const order = parseOrder(url.searchParams.get("order"));
    const limit = url.searchParams.get("limit");
    const offset = url.searchParams.get("offset");
    // PostgREST resolves an embed through its foreign key even when the caller
    // did not select that column, so request it and drop it again afterwards.
    const fkColumns = embeds.map(embed => RELATIONS[table]?.[embed.name]?.fk).filter(Boolean);
    const hidden = [];
    let projection = "*";
    if (baseColumns.length && baseColumns[0] !== "*") {
      const requested = [...baseColumns];
      for (const fk of fkColumns) {
        if (!requested.includes(fk)) {
          requested.push(fk);
          hidden.push(fk);
        }
      }
      projection = requested.join(", ");
    }
    const sql =
      `select ${projection} from public."${table}"${where}${order}` +
      (limit ? ` limit ${Number(limit)}` : "") +
      (offset ? ` offset ${Number(offset)}` : "");

    const result = await db.query(sql, params);
    let rows = result.rows;

    for (const embed of embeds) {
      const relation = RELATIONS[table]?.[embed.name];
      if (!relation) throw new Error(`Unsupported embed ${table}.${embed.name}`);
      const ids = [...new Set(rows.map(row => row[relation.fk]).filter(value => value !== null && value !== undefined))];
      if (!ids.length) {
        rows = rows.map(row => ({ ...row, [embed.name]: null }));
        continue;
      }
      const inner = splitTopLevel(embed.columns);
      const wantsId = inner.length === 0 || inner.includes("*") || inner.includes("id");
      const innerProjection =
        inner.length && !inner.includes("*") ? [...new Set(["id", ...inner])].join(", ") : "*";
      const related = await db.query(
        `select ${innerProjection} from public."${relation.table}" where id = any($1::bigint[])`,
        [ids]
      );
      const byId = new Map(
        related.rows.map(row => {
          if (wantsId) return [String(row.id), row];
          const { id, ...rest } = row;
          return [String(id), rest];
        })
      );
      rows = rows.map(row => ({ ...row, [embed.name]: byId.get(String(row[relation.fk])) ?? null }));

      // `relation.column=eq.x` filters on the embedded row; `!inner` also drops
      // parent rows that have no matching relation at all.
      const dotted = [...url.searchParams.entries()].filter(([key]) => key.startsWith(`${embed.name}.`));
      if (dotted.length) {
        rows = rows.filter(row => {
          const relatedRow = row[embed.name];
          if (!relatedRow) return !embed.inner;
          return dotted.every(([key, raw]) => {
            const match = /^(eq|neq|in)\.(.*)$/s.exec(raw);
            if (!match) return true;
            const column = key.slice(embed.name.length + 1);
            const value = relatedRow[column];
            if (match[1] === "eq") return String(value) === match[2];
            if (match[1] === "neq") return String(value) !== match[2];
            return match[2].replace(/^\(|\)$/g, "").split(",").map(item => item.trim()).includes(String(value));
          });
        });
      } else if (embed.inner) {
        rows = rows.filter(row => row[embed.name]);
      }
    }

    if (hidden.length) {
      rows = rows.map(row => {
        const copy = { ...row };
        for (const column of hidden) delete copy[column];
        return copy;
      });
    }

    if (single) {
      if (rows.length !== 1) {
        return { status: 406, body: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `Results contain ${rows.length} rows` } };
      }
      return { status: 200, body: rows[0] };
    }
    return { status: 200, body: rows };
  }

  async function callFunction(name, args) {
    const names = Object.keys(args ?? {});
    const placeholders = names.map((_, index) => `$${index + 1}`).join(", ");
    const assignments = names.map((key, index) => `${key} => $${index + 1}`).join(", ");
    const values = names.map(key => args[key]);
    const sql = names.length
      ? `select public.${name}(${assignments}) as result`
      : `select public.${name}() as result`;
    void placeholders;
    const result = await db.query(sql, values);
    lastCommitAt = Date.now();
    return result.rows[0]?.result ?? null;
  }

  async function patchTable(table, url, body) {
    const columns = await columnsFor(table);
    const numeric = numericColumns.get(table) ?? new Set();
    const keys = Object.keys(body ?? {}).filter(key => columns.includes(key));
    if (!keys.length) return { status: 204, body: undefined };
    const { clauses, params } = parseFilters(url, {
      numeric,
      boolean: booleanColumns.get(table) ?? new Set(),
    });
    const assignments = keys.map((key, index) => `"${key}" = $${index + 1}`);
    const values = [...keys.map(key => body[key]), ...params];
    const where = clauses.length
      ? ` where ${clauses.join(" and ").replace(/\$(\d+)/g, (_, index) => `$${Number(index) + keys.length}`)}`
      : "";
    const sql = `update public."${table}" set ${assignments.join(", ")}${where} returning *`;
    const result = await db.query(sql, values);
    lastCommitAt = Date.now();
    return { status: 200, body: result.rows };
  }

  async function insertTable(table, body) {
    const rows = Array.isArray(body) ? body : [body];
    if (!rows.length) return { status: 201, body: [] };
    const columns = await columnsFor(table);
    const keys = Object.keys(rows[0]).filter(key => columns.includes(key));
    const values = [];
    const tuples = rows.map(row => {
      const placeholders = keys.map(key => {
        values.push(row[key]);
        return `$${values.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const sql = `insert into public."${table}" (${keys.map(key => `"${key}"`).join(", ")}) values ${tuples.join(", ")} returning *`;
    const result = await db.query(sql, values);
    lastCommitAt = Date.now();
    return { status: 201, body: result.rows };
  }

  async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  const storageObjects = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS,HEAD",
    };
    const send = (status, body, extra = {}) => {
      response.writeHead(status, { ...headers, ...extra });
      response.end(body === undefined ? "" : json(body));
    };

    if (request.method === "OPTIONS") {
      response.writeHead(204, headers);
      response.end();
      return;
    }

    try {
      // ---- GoTrue ---------------------------------------------------------
      if (url.pathname === "/auth/v1/token" && request.method === "POST") {
        const body = (await readBody(request)) ?? {};
        const account = users[body.email];
        if (!account || body.password !== account.password) {
          send(400, { error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials" });
          return;
        }
        const token = [...tokens.entries()].find(([, user]) => user.id === account.id)?.[0];
        send(200, {
          access_token: token,
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: `refresh-${token}`,
          user: {
            id: account.id,
            aud: "authenticated",
            role: "authenticated",
            email: body.email,
            email_confirmed_at: new Date().toISOString(),
            app_metadata: { provider: "email", providers: ["email"] },
            user_metadata: { full_name: account.displayName ?? null },
            created_at: new Date().toISOString(),
          },
        });
        return;
      }

      if (url.pathname === "/auth/v1/user" && request.method === "GET") {
        const header = request.headers.authorization ?? "";
        const token = header.replace(/^Bearer\s+/i, "");
        const user = tokens.get(token);
        if (!user) {
          send(401, { code: 401, msg: "invalid claim: missing sub claim" });
          return;
        }
        send(200, {
          id: user.id,
          aud: "authenticated",
          role: "authenticated",
          email: user.email,
          app_metadata: { provider: "email" },
          user_metadata: {},
          created_at: new Date().toISOString(),
        });
        return;
      }

      if (url.pathname === "/auth/v1/logout") {
        send(204, undefined);
        return;
      }

      if (url.pathname === "/auth/v1/settings" && request.method === "GET") {
        send(200, { external: { email: true }, disable_signup: false, mailer_autoconfirm: true });
        return;
      }

      // ---- GoTrue admin API (service role): the Worker's user management ----
      const adminUser = /^\/auth\/v1\/admin\/users(?:\/([0-9a-f-]{36}))?$/i.exec(url.pathname);
      if (adminUser) {
        const shape = row => ({
          id: row.id,
          aud: "authenticated",
          role: "authenticated",
          email: row.email,
          email_confirmed_at: row.email_confirmed_at ? new Date(row.email_confirmed_at).toISOString() : null,
          user_metadata: row.raw_user_meta_data ?? {},
          app_metadata: { provider: "email", providers: ["email"], ...(row.raw_app_meta_data ?? {}) },
        });
        const id = adminUser[1];
        if (!id && request.method === "POST") {
          const body = (await readBody(request)) ?? {};
          const email = String(body.email ?? "").toLowerCase();
          const taken = await db.query("select 1 from auth.users where lower(email) = $1", [email]);
          if (taken.rows.length || users[email]) {
            send(422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
            return;
          }
          const inserted = await db.query(
            `insert into auth.users (email, email_confirmed_at, raw_user_meta_data, raw_app_meta_data)
             values ($1, case when $2 then now() end, $3, $4) returning *`,
            [email, body.email_confirm === true, JSON.stringify(body.user_metadata ?? {}), JSON.stringify(body.app_metadata ?? {})]
          );
          const row = inserted.rows[0];
          users[email] = { password: body.password, id: row.id, displayName: body.user_metadata?.full_name };
          tokens.set(`test-token-${row.id}`, { id: row.id, email });
          lastCommitAt = Date.now();
          send(200, shape(row));
          return;
        }
        if (id && request.method === "GET") {
          const found = await db.query("select * from auth.users where id = $1", [id]);
          if (!found.rows.length) {
            send(404, { code: 404, error_code: "user_not_found", msg: "User not found" });
            return;
          }
          send(200, shape(found.rows[0]));
          return;
        }
        if (id && request.method === "PUT") {
          const body = (await readBody(request)) ?? {};
          const found = await db.query(
            "update auth.users set email_confirmed_at = case when $2 then coalesce(email_confirmed_at, now()) else email_confirmed_at end where id = $1 returning *",
            [id, body.email_confirm === true]
          );
          if (!found.rows.length) {
            send(404, { code: 404, error_code: "user_not_found", msg: "User not found" });
            return;
          }
          const account = Object.values(users).find(entry => entry.id === id);
          if (account && body.password) account.password = body.password;
          send(200, shape(found.rows[0]));
          return;
        }
        if (id && request.method === "DELETE") {
          await db.query("delete from auth.users where id = $1", [id]);
          for (const [email, entry] of Object.entries(users)) if (entry.id === id) delete users[email];
          send(200, {});
          return;
        }
      }

      // ---- Test-only admin (loopback scripts only) -------------------------
      // ---- Storage (only what the app uses: upload + public read) ---------
      // Objects live in memory for the lifetime of the local stack.
      const uploadMatch = /^\/storage\/v1\/object\/(?!public\/)([a-z0-9_-]+)\/(.+)$/i.exec(url.pathname);
      if (uploadMatch && (request.method === "POST" || request.method === "PUT")) {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const key = `${uploadMatch[1]}/${decodeURIComponent(uploadMatch[2])}`;
        if (storageObjects.has(key) && request.headers["x-upsert"] !== "true") {
          send(409, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
          return;
        }
        storageObjects.set(key, {
          body: Buffer.concat(chunks),
          contentType: String(request.headers["content-type"] ?? "application/octet-stream"),
        });
        send(200, { Key: key, Id: key });
        return;
      }
      const publicMatch = /^\/storage\/v1\/object\/public\/([a-z0-9_-]+)\/(.+)$/i.exec(url.pathname);
      if (publicMatch && (request.method === "GET" || request.method === "HEAD")) {
        const stored = storageObjects.get(`${publicMatch[1]}/${decodeURIComponent(publicMatch[2])}`);
        if (!stored) {
          send(404, { statusCode: "404", error: "not_found", message: "Object not found" });
          return;
        }
        response.writeHead(200, {
          "content-type": stored.contentType,
          "content-length": String(stored.body.length),
          "cache-control": "public, max-age=60",
          "access-control-allow-origin": "*",
        });
        response.end(request.method === "HEAD" ? undefined : stored.body);
        return;
      }

      if (url.pathname === "/__test__/sql" && request.method === "POST") {
        const body = (await readBody(request)) ?? {};
        const result = await db.query(String(body.sql ?? ""), body.params ?? []);
        lastCommitAt = Date.now();
        send(200, { rows: result.rows });
        return;
      }

      // ---- PostgREST RPC --------------------------------------------------
      const rpcMatch = /^\/rest\/v1\/rpc\/([a-z_]+)$/i.exec(url.pathname);
      if (rpcMatch && request.method === "POST") {
        const body = (await readBody(request)) ?? {};
        const result = await callFunction(rpcMatch[1], body);
        send(200, result);
        return;
      }

      // ---- PostgREST table ------------------------------------------------
      const tableMatch = /^\/rest\/v1\/([a-z_]+)$/i.exec(url.pathname);
      if (tableMatch) {
        const table = tableMatch[1];
        await columnsFor(table);
        const single = String(request.headers.accept ?? "").includes("vnd.pgrst.object");
        const prefer = String(request.headers.prefer ?? "");

        if (request.method === "GET" || request.method === "HEAD") {
          if (prefer.includes("count=exact")) {
            // GET with a count returns the rows too (`select(..., { count })`);
            // HEAD (`head: true`) returns only the count.
            const numeric = numericColumns.get(table) ?? new Set();
            const { clauses, params } = parseFilters(url, {
      numeric,
      boolean: booleanColumns.get(table) ?? new Set(),
    });
            const where = clauses.length ? ` where ${clauses.join(" and ")}` : "";
            const counted = await db.query(`select count(*)::int as count from public."${table}"${where}`, params);
            if (request.method === "GET") {
              const result = await selectTable(table, url, single);
              send(result.status, result.body, { "content-range": `*/${counted.rows[0].count}` });
              return;
            }
            send(200, undefined, { "content-range": `*/${counted.rows[0].count}` });
            return;
          }
          const result = await selectTable(table, url, single);
          send(result.status, result.body);
          return;
        }

        if (request.method === "PATCH") {
          const result = await patchTable(table, url, (await readBody(request)) ?? {});
          if (result.status === 204) {
            send(204, undefined);
            return;
          }
          send(prefer.includes("return=representation") ? 200 : 204, prefer.includes("return=representation") ? result.body : undefined);
          return;
        }

        if (request.method === "POST") {
          const result = await insertTable(table, (await readBody(request)) ?? {});
          if (single) {
            // `.insert(...).select("id").single()` expects one object, not an array.
            if (result.body.length !== 1) {
              send(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
              return;
            }
            send(201, result.body[0]);
            return;
          }
          send(201, prefer.includes("return=representation") ? result.body : undefined);
          return;
        }

        if (request.method === "DELETE") {
          const numeric = numericColumns.get(table) ?? new Set();
          const { clauses, params } = parseFilters(url, {
      numeric,
      boolean: booleanColumns.get(table) ?? new Set(),
    });
          const where = clauses.length ? ` where ${clauses.join(" and ")}` : "";
          await db.query(`delete from public."${table}"${where}`, params);
          lastCommitAt = Date.now();
          send(204, undefined);
          return;
        }
      }

      send(404, { message: `Unhandled ${request.method} ${url.pathname}` });
    } catch (error) {
      const message = String(error?.message ?? error);
      // PostgREST reports a raised SQL error as 400 with the raws message, which
      // is what `toDbError` parses back into a stable code.
      send(400, { code: error?.code ?? "P0001", message, details: null, hint: null });
    }
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  log(`local supabase (${database ? "postgres" : "pglite"} + ${files.length} migrations) on :${port}`);

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    db,
    users,
    /** Direct SQL, used by the harness to prove a mutation really committed. */
    query: (sql, params) => db.query(sql, params),
    get lastCommitAt() {
      return lastCommitAt;
    },
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      await db.close();
    },
  };
}
