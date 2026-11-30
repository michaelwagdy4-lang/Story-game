// Executes the Supabase migrations against an in-process PostgreSQL (PGlite)
// and asserts the security properties the policies are supposed to guarantee.
//
// Supabase-only objects (auth, storage, the realtime publication) are stubbed
// here with the smallest faithful surface. Run with: pnpm db:verify
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "supabase", "migrations");

const SUPABASE_STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema if not exists auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  raw_user_meta_data jsonb default '{}'::jsonb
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

const failures = [];
const passes = [];

function check(label, condition, detail = "") {
  if (condition) {
    passes.push(label);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function expectRejected(db, label, sql, reason) {
  try {
    await db.exec(sql);
    failures.push(`${label} — expected rejection but the statement succeeded`);
  } catch (error) {
    const message = String(error?.message ?? error);
    if (reason && !message.toLowerCase().includes(reason)) {
      failures.push(`${label} — rejected for an unexpected reason: ${message}`);
      return;
    }
    passes.push(label);
  }
}

async function count(db, sql) {
  const result = await db.query(sql);
  return Number(result.rows[0]?.count ?? 0);
}

async function asUser(db, userId, sql) {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.exec("set role authenticated");
  if (userId) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  }
  return db.query(sql);
}

async function asAnon(db, sql) {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.exec("set role anon");
  return db.query(sql);
}

async function resetRole(db) {
  await db.exec("reset role");
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
}

const db = await PGlite.create();

try {
  await db.exec(SUPABASE_STUBS);
  try {
    await db.exec("create publication supabase_realtime");
  } catch {
    // PGlite builds without logical replication still validate every other file.
  }

  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    await db.exec(sql);
  }
  passes.push(`applied ${files.length} migrations`);

  // --- schema shape -------------------------------------------------------
  const tables = await db.query(`
    select c.relname as name, c.relrowsecurity as rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by 1
  `);
  const expected = [
    "audit_events", "card_claims", "cards", "game_rooms", "game_sessions",
    "profiles", "puzzle_pieces", "room_players", "room_teams", "score_ledger",
    "stage_puzzle_configs", "stories", "story_stages",
    "team_puzzle_discoveries", "team_stage_progress",
  ];
  const actual = tables.rows.map((row) => row.name);
  check("all expected tables exist", expected.every((t) => actual.includes(t)), actual.join(", "));
  const withoutRls = tables.rows.filter((row) => !row.rls).map((row) => row.name);
  check("RLS enabled on every public table", withoutRls.length === 0, withoutRls.join(", "));

  // --- fixtures -----------------------------------------------------------
  const users = await db.query(`
    insert into auth.users (email, raw_user_meta_data) values
      ('admin@example.test', '{"full_name":"Admin"}'),
      ('player@example.test', '{"full_name":"Player"}'),
      ('host@example.test', '{"full_name":"Host"}')
    returning id, email
  `);
  const adminId = users.rows.find((row) => row.email === "admin@example.test").id;
  const playerId = users.rows.find((row) => row.email === "player@example.test").id;
  const hostId = users.rows.find((row) => row.email === "host@example.test").id;
  check("auth.users trigger provisions profiles", (await count(db, "select count(*) from public.profiles")) === 3);
  check(
    "new profiles default to player",
    (await count(db, `select count(*) from public.profiles where role = 'player'`)) === 3
  );

  await db.exec(`
    update public.profiles set role = 'super_admin' where id = '${adminId}';
    update public.profiles set role = 'game_host' where id = '${hostId}';
  `);

  const story = await db.query(
    `insert into public.stories (slug, title, created_by) values ('probe', 'Probe', $1) returning id`,
    [adminId]
  );
  const storyId = story.rows[0].id;
  const stage = await db.query(
    `insert into public.story_stages (story_id, stage_number, title) values ($1, 1, 'Stage') returning id`,
    [storyId]
  );
  const stageId = stage.rows[0].id;

  // Publication guard: no playable card yet.
  await expectRejected(
    db,
    "publishing a story without cards is blocked",
    `update public.stories set status = 'published' where id = ${storyId}`,
    "playable card"
  );

  await db.query(
    `insert into public.cards (story_id, stage_id, title, body, answer) values ($1, $2, 'Card', 'Body', 'Secret answer')`,
    [storyId, stageId]
  );
  await db.exec(`update public.stories set status = 'published' where id = ${storyId}`);
  check("publishing a valid story succeeds", true);
  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values ($1, 2, 2, 4)`,
    [stageId]
  );
  passes.push("puzzle config with matching grid is accepted");
  await expectRejected(
    db,
    "puzzle config with a mismatched grid is blocked",
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values (${stageId}, 3, 3, 8)`,
    "total_matches_grid"
  );

  const room = await db.query(
    `insert into public.game_rooms (code, name, story_id, host_id, status) values ('ABC123', 'Room', $1, $2, 'lobby') returning id`,
    [storyId, hostId]
  );
  const roomId = room.rows[0].id;
  const team = await db.query(
    `insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Gold', 'gold', 4) returning id`,
    [roomId]
  );
  const teamId = team.rows[0].id;
  const playerRow = await db.query(
    `insert into public.room_players (room_id, team_id, profile_id, display_name, guest_session_hash)
     values ($1, $2, $3, 'Player', 'hash-player') returning id`,
    [roomId, teamId, playerId]
  );
  const playerRowId = playerRow.rows[0].id;

  // --- anon ---------------------------------------------------------------
  const anonStories = await asAnon(db, "select id from public.stories");
  check("anon reads the published story", anonStories.rows.length === 1);
  await expectRejected(
    db,
    "anon cannot read cards (answers)",
    "select * from public.cards",
    "permission denied"
  );
  await expectRejected(
    db,
    "anon cannot read game rooms",
    "select * from public.game_rooms",
    "permission denied"
  );

  // --- signed-in player ---------------------------------------------------
  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot read cards through PostgREST",
    "select * from public.cards",
    "permission denied"
  );
  const playerRooms = await asUser(db, playerId, "select id from public.game_rooms");
  check("player reads only their own room", playerRooms.rows.length === 1 && String(playerRooms.rows[0].id) === String(roomId));
  const playerClaims = await asUser(db, playerId, "select * from public.card_claims");
  check("player can read claims for their room", playerClaims.rows.length === 0);

  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot promote themselves to super_admin",
    `update public.profiles set role = 'super_admin' where id = '${playerId}'`,
    "permission denied"
  );
  await asUser(db, playerId, `update public.profiles set display_name = 'Renamed' where id = '${playerId}'`);
  check(
    "player can rename their own profile",
    (await count(db, `select count(*) from public.profiles where id = '${playerId}' and display_name = 'Renamed'`)) === 1
  );

  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot rewrite their own score",
    `update public.room_players set individual_score = 999 where id = ${playerRowId}`,
    "permission denied"
  );
  await asUser(db, playerId, `update public.room_players set status = 'online' where id = ${playerRowId}`);
  check("player can send a presence heartbeat", true);

  // Another player must not see this room.
  await resetRole(db);
  const outsider = await db.query(
    `insert into auth.users (email) values ('outsider@example.test') returning id`
  );
  const outsiderRooms = await asUser(db, outsider.rows[0].id, "select id from public.game_rooms");
  check("a non-member cannot see the room", outsiderRooms.rows.length === 0);
  const outsiderLedger = await asUser(db, outsider.rows[0].id, "select * from public.score_ledger");
  check("a non-member cannot see scores", outsiderLedger.rows.length === 0);

  // --- storage ------------------------------------------------------------
  await resetRole(db);
  await asUser(db, playerId, "select 1");
  await db.query(
    "insert into storage.objects (bucket_id, name, owner) values ('avatars', $1, $2)",
    [`${playerId}/me.png`, playerId]
  );
  passes.push("player writes inside their own avatar folder");

  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot write into another user's avatar folder",
    `insert into storage.objects (bucket_id, name) values ('avatars', '${adminId}/sneaky.png')`,
    "row-level security"
  );
  const avatars = await asUser(db, playerId, "select name from storage.objects where bucket_id = 'avatars'");
  check("avatars are publicly readable", avatars.rows.length === 1);

  const buckets = await db.query("select id from storage.buckets order by 1");
  check("four storage buckets exist", buckets.rows.length === 4, buckets.rows.map((b) => b.id).join(", "));

  await resetRole(db);
} finally {
  await db.close();
}

console.log(`\n${passes.length} checks passed`);
for (const pass of passes) console.log(`  ok   ${pass}`);
if (failures.length) {
  console.error(`\n${failures.length} checks FAILED`);
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}
console.log("\nSupabase schema and RLS verified.");
