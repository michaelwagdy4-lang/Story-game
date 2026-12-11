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
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb
);
-- GoTrue's login tables, as far as sq_revoke_user_sessions touches them.
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null);
create table auth.refresh_tokens (id bigserial primary key, user_id varchar(255), session_id uuid);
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
-- A Supabase project also grants EXECUTE on every new function in public to
-- the browser roles EXPLICITLY, so "revoke ... from public" alone leaves them
-- callable through /rest/v1/rpc. Mirror that, or the check below proves nothing.
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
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
    if (reason && !message.toLowerCase().includes(reason.toLowerCase())) {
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
    "accepted_stage_cards", "audit_events", "card_categories", "card_claims", "cards",
    "game_rooms", "game_sessions", "game_stage_category_progress", "profiles",
    "puzzle_pieces", "role_requests", "room_players", "room_teams", "score_ledger",
    "stage_category_limits", "stage_puzzle_configs", "stories", "story_stages",
    "team_puzzle_discoveries", "team_stage_progress",
  ];
  const actual = tables.rows.map((row) => row.name);
  check("all expected tables exist", expected.every((t) => actual.includes(t)), actual.join(", "));
  const withoutRls = tables.rows.filter((row) => !row.rls).map((row) => row.name);
  check("RLS enabled on every public table", withoutRls.length === 0, withoutRls.join(", "));

  // The trusted Worker path uses service_role with PostgREST. Without explicit
  // grants it gets "permission denied for table" even though the key is valid.
  // Every table the Worker queries must be readable, and nothing more: no
  // TRUNCATE, no DDL ownership.
  const workerTables = [
    "profiles", "stories", "story_stages", "cards", "card_categories", "stage_category_limits",
    "stage_puzzle_configs", "puzzle_pieces", "game_rooms", "room_teams", "room_players",
    "game_sessions", "team_stage_progress", "team_puzzle_discoveries",
    "game_stage_category_progress", "card_claims", "accepted_stage_cards", "score_ledger",
    "audit_events",
  ];
  await db.exec("set role service_role");
  for (const table of workerTables) {
    try {
      await db.query(`select * from public.${table} limit 1`);
      passes.push(`service_role can read ${table}`);
    } catch (error) {
      failures.push(`service_role can read ${table} — ${error?.message ?? error}`);
    }
  }
  await expectRejected(
    db,
    "service_role has no TRUNCATE privilege",
    "truncate table public.cards",
    "permission denied"
  );
  await db.exec("reset role");

  // Live Supabase defaults leave service_role with TRUNCATE/REFERENCES/TRIGGER
  // and no data privilege at all. Re-apply the grant migration over that shape
  // and prove it converges on data privileges only.
  await db.exec("grant all privileges on all tables in schema public to service_role");
  await db.exec(
    await readFile(path.join(migrationsDir, "20261130150000_storyquest_service_role_grants.sql"), "utf8")
  );
  await db.exec("set role service_role");
  await expectRejected(
    db,
    "re-applying the grant migration revokes a blanket TRUNCATE privilege",
    "truncate table public.cards",
    "permission denied"
  );
  await expectRejected(
    db,
    "service_role does not own the tables",
    "drop table public.cards",
    "must be owner"
  );
  await db.query("select * from public.cards limit 1");
  passes.push("service_role still reads the tables after the revoke");
  await db.exec("reset role");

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
  // Four correct cards: the stage's picture is cut into four pieces.
  for (const title of ["Card two", "Card three", "Card four"]) {
    await db.query(`insert into public.cards (story_id, stage_id, title, body) values ($1, $2, $3, 'Body')`, [
      storyId,
      stageId,
      title,
    ]);
  }
  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values ($1, 2, 2, 4)`,
    [stageId]
  );
  passes.push("puzzle config with matching grid is accepted");
  await expectRejected(
    db,
    "puzzle config with more pieces than its grid is blocked",
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values (${stageId}, 3, 3, 10)`,
    "total_fits_grid"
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
  // 20261212130000: claims and the score ledger would tell which card ids are
  // right for which stage, so browser roles cannot read them at all.
  await expectRejected(db, "a player cannot read card claims directly", "select * from public.card_claims", "permission denied");
  await asUser(db, playerId, "select 1");
  await expectRejected(db, "a player cannot read the score ledger directly", "select * from public.score_ledger", "permission denied");

  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot promote themselves to super_admin",
    `update public.profiles set role = 'super_admin' where id = '${playerId}'`,
    "permission denied"
  );
  await resetRole(db);

  // A content admin edits stories but cannot publish or archive one by
  // writing to PostgREST directly; a super admin can.
  await db.exec(`update public.profiles set role = 'content_admin' where id = '${playerId}'`);
  const draftStory = (
    await db.query(`insert into public.stories (slug, title, created_by) values ('guarded', 'Guarded', $1) returning id`, [adminId])
  ).rows[0].id;
  // Playable, so only the new guard can stop the publication.
  const guardedStage = (
    await db.query(`insert into public.story_stages (story_id, stage_number, title) values ($1, 1, 'Only') returning id`, [draftStory])
  ).rows[0].id;
  await db.query(`insert into public.cards (story_id, stage_id, title, body) values ($1, $2, 'Card', 'Body')`, [draftStory, guardedStage]);
  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "a content admin cannot publish a story through PostgREST",
    `update public.stories set status = 'published' where id = ${draftStory}`,
    "only super admins may publish"
  );
  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "a content admin cannot create an already published story",
    `insert into public.stories (slug, title, created_by, status) values ('sneaky', 'Sneaky', '${playerId}', 'published')`,
    "only super admins may publish"
  );
  await asUser(db, playerId, `update public.stories set status = 'under_review', title = 'Reviewed' where id = ${draftStory}`);
  await resetRole(db);
  check(
    "a content admin still edits and submits a story for review",
    (await count(db, `select count(*) from public.stories where id = ${draftStory} and status = 'under_review' and title = 'Reviewed'`)) === 1
  );
  await asUser(db, adminId, `update public.stories set status = 'archived' where id = ${draftStory}`);
  await resetRole(db);
  check(
    "a super admin can still archive a story",
    (await count(db, `select count(*) from public.stories where id = ${draftStory} and status = 'archived'`)) === 1
  );
  await db.exec(`update public.profiles set role = 'player' where id = '${playerId}'`);

  await expectRejected(
    db,
    "the last super admin cannot be demoted, even by the service role",
    `set role service_role; update public.profiles set role = 'player' where id = '${adminId}'`,
    "LAST_SUPER_ADMIN"
  );
  await resetRole(db);
  await db.exec(`set role service_role; update public.profiles set role = 'super_admin' where id = '${hostId}'`);
  await db.exec(`update public.profiles set role = 'game_host' where id = '${hostId}'`);
  await resetRole(db);
  check(
    "a super admin can be demoted while another remains",
    (await count(db, `select count(*) from public.profiles where id = '${hostId}' and role = 'game_host'`)) === 1 &&
      (await count(db, `select count(*) from public.profiles where role = 'super_admin'`)) === 1
  );
  await db.exec(
    `insert into public.audit_events (actor_id, action, entity_type, entity_id) values ('${adminId}', 'probe.created', 'probe', '1')`
  );
  let playerSeesAudit;
  try {
    const seen = await asUser(db, playerId, "select count(*)::int as total from public.audit_events");
    playerSeesAudit = Number(seen.rows[0].total) > 0;
  } catch (error) {
    playerSeesAudit = !/permission denied/i.test(String(error?.message ?? error));
  }
  await resetRole(db);
  check("players cannot read the audit log", playerSeesAudit === false);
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

  // Avatar choice: only the Worker writes avatar_key, and only valid keys.
  await asUser(db, playerId, "select 1");
  await expectRejected(
    db,
    "player cannot write their avatar_key directly",
    `update public.room_players set avatar_key = 'v1.000000' where id = ${playerRowId}`,
    "permission denied"
  );
  await resetRole(db);
  await db.exec(`update public.room_players set avatar_key = 'v1.214021' where id = ${playerRowId}`);
  check(
    "a valid avatar_key is stored",
    (await count(db, `select count(*) from public.room_players where id = ${playerRowId} and avatar_key = 'v1.214021'`)) === 1
  );
  await expectRejected(
    db,
    "a malformed avatar_key is rejected by the check constraint",
    `update public.room_players set avatar_key = 'javascript:x' where id = ${playerRowId}`,
    "room_players_avatar_key_format"
  );

  // Another player must not see this room.
  await resetRole(db);
  const outsider = await db.query(
    `insert into auth.users (email) values ('outsider@example.test') returning id`
  );
  const outsiderRooms = await asUser(db, outsider.rows[0].id, "select id from public.game_rooms");
  check("a non-member cannot see the room", outsiderRooms.rows.length === 0);
  await asUser(db, outsider.rows[0].id, "select 1");
  await expectRejected(db, "a non-member cannot see scores", "select * from public.score_ledger", "permission denied");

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

  // =========================================================================

  // Atomic gameplay functions (H1 projection, H3 single scoring)
  // =========================================================================
  await resetRole(db);

  const joined = await db.query(
    "select public.sq_join_room('abc123', 'hash-guest-2', 'Guest Two') as result"
  );
  check("sq_join_room places a new player", joined.rows[0].result.rejoined === false);
  const rejoined = await db.query(
    "select public.sq_join_room('ABC123', 'hash-guest-2', 'Guest Two') as result"
  );
  check(
    "sq_join_room is idempotent for the same guest session",
    rejoined.rows[0].result.rejoined === true &&
      String(rejoined.rows[0].result.playerId) === String(joined.rows[0].result.playerId)
  );

  // ---- Removing a player is final and frees their seat ---------------------
  const seatRoom = await db.query(
    `insert into public.game_rooms (code, name, story_id, host_id, status, max_players, team_count, players_per_team)
     values ('SEAT01', 'One seat', $1, $2, 'lobby', 1, 2, 1) returning id`,
    [story.rows[0].id, hostId]
  );
  await db.query(
    `insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Gold', 'gold', 1)`,
    [seatRoom.rows[0].id]
  );
  const seated = await db.query("select public.sq_join_room('SEAT01', 'hash-seat-1', 'First') as result");
  const seatedId = seated.rows[0].result.playerId;
  await expectRejected(
    db,
    "a full room refuses another player",
    "select public.sq_join_room('SEAT01', 'hash-seat-2', 'Second')",
    "ROOM_FULL"
  );
  await db.exec(`update public.room_players set status = 'removed' where id = ${seatedId}`);
  await db.exec(`update public.room_players set status = 'offline' where id = ${seatedId}`);
  check(
    "a removed player stays removed when a presence write arrives later",
    (await count(db, `select count(*) from public.room_players where id = ${seatedId} and status = 'removed'`)) === 1
  );
  await expectRejected(
    db,
    "a removed player cannot rejoin with the same guest session",
    "select public.sq_join_room('SEAT01', 'hash-seat-1', 'First')",
    "PLAYER_REMOVED"
  );
  const replacement = await db.query("select public.sq_join_room('SEAT01', 'hash-seat-2', 'Second') as result");
  check("removing a player frees their seat", replacement.rows[0].result.rejoined === false);

  // ---- Story missions ------------------------------------------------------
  check(
    "stories carry an optional mission, final objective, ending and learning summary",
    (await count(
      db,
      `select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'stories'
         and column_name in ('mission_brief', 'final_objective', 'conclusion_text', 'learning_summary') and is_nullable = 'YES'`
    )) === 4
  );
  check(
    "stages carry an optional chapter introduction, objective and discovery",
    (await count(
      db,
      `select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'story_stages'
         and column_name in ('chapter_intro', 'objective', 'discovery_title', 'discovery_text') and is_nullable = 'YES'`
    )) === 4
  );

  // ---- Team assignment modes -----------------------------------------------
  check(
    "existing rooms default to automatic team assignment",
    (await count(db, "select count(*) from public.game_rooms where code = 'SEAT01' and team_assignment_mode = 'auto' and allow_team_switch")) === 1
  );
  await expectRejected(
    db,
    "an unknown team assignment mode is refused",
    "update public.game_rooms set team_assignment_mode = 'random' where code = 'SEAT01'",
    "game_rooms_team_assignment_mode_valid"
  );
  const pickRoom = await db.query(
    `insert into public.game_rooms
       (code, name, story_id, host_id, status, max_players, team_count, players_per_team, team_assignment_mode, allow_team_switch)
     values ('PICK01', 'Choose', $1, $2, 'lobby', 4, 2, 1, 'choose', false) returning id`,
    [story.rows[0].id, hostId]
  );
  const pickRoomId = pickRoom.rows[0].id;
  const pickTeams = await db.query(
    `insert into public.room_teams (room_id, name, color, max_players)
     values ($1, 'Gold', 'gold', 1), ($1, 'Teal', 'teal', 1) returning id`,
    [pickRoomId]
  );
  const [goldTeam, tealTeam] = pickTeams.rows.map(row => row.id);
  const chooser = (await db.query("select public.sq_join_room('PICK01', 'hash-pick-1', 'Chooser') as result")).rows[0].result;
  check("in a 'choose' room a player joins without a team", chooser.teamId === null);
  const rival = (await db.query("select public.sq_join_room('PICK01', 'hash-pick-2', 'Rival') as result")).rows[0].result;
  const picked = await db.query("select public.sq_set_player_team($1::bigint, $2::bigint) as result", [chooser.playerId, goldTeam]);
  check("a player can choose a team with a free seat", String(picked.rows[0].result.teamId) === String(goldTeam));
  await expectRejected(
    db,
    "a full team refuses another player",
    `select public.sq_set_player_team(${rival.playerId}, ${goldTeam})`,
    "TEAM_FULL"
  );
  await expectRejected(
    db,
    "a room that freezes choices refuses a switch",
    `select public.sq_set_player_team(${chooser.playerId}, ${tealTeam})`,
    "TEAM_SWITCH_DISABLED"
  );
  await expectRejected(
    db,
    "the host override still respects team capacity",
    `select public.sq_set_player_team(${rival.playerId}, ${goldTeam}, true)`,
    "TEAM_FULL"
  );
  const hostMove = await db.query("select public.sq_set_player_team($1::bigint, $2::bigint, true) as result", [chooser.playerId, tealTeam]);
  check("the host can move a player even when switching is frozen", hostMove.rows[0].result.changed === true);
  // A closed team keeps its members and takes nobody: not by choice, not by
  // the host's move, not by automatic seating.
  await db.query("select public.sq_set_team_locked($1::bigint, true)", [tealTeam]);
  await expectRejected(
    db,
    "nobody can be moved out of a closed team, not even by the host",
    `select public.sq_set_player_team(${chooser.playerId}, ${goldTeam}, true)`,
    "TEAM_LOCKED"
  );
  await db.query("select public.sq_set_team_locked($1::bigint, false)", [tealTeam]);
  await db.query("select public.sq_set_team_locked($1::bigint, true)", [goldTeam]);
  await expectRejected(
    db,
    "a closed team refuses a player even when it has a free seat",
    `select public.sq_set_player_team(${rival.playerId}, ${goldTeam}, true)`,
    "TEAM_LOCKED"
  );
  await expectRejected(
    db,
    "automatic seating skips a closed team",
    `select public.sq_auto_assign_players(${pickRoomId})`,
    "NO_SEAT"
  );
  await db.query("select public.sq_set_team_locked($1::bigint, false)", [goldTeam]);
  const seatedCount = await db.query("select public.sq_auto_assign_players($1::bigint) as result", [pickRoomId]);
  check(
    "players without a team are seated when the game starts",
    Number(seatedCount.rows[0].result) === 1 &&
      (await count(db, `select count(*) from public.room_players where room_id = ${pickRoomId} and team_id is null`)) === 0
  );
  await expectRejected(
    db,
    "an automatic room does not let players choose",
    `select public.sq_set_player_team(${replacement.rows[0].result.playerId}, (select id from public.room_teams where room_id = ${seatRoom.rows[0].id} limit 1))`,
    "TEAM_CHOICE_DISABLED"
  );
  await db.exec(`update public.game_rooms set status = 'active' where id = ${pickRoomId}`);
  await expectRejected(
    db,
    "teams are locked once the game starts",
    `select public.sq_set_player_team(${chooser.playerId}, ${goldTeam}, true)`,
    "TEAMS_LOCKED"
  );

  for (let piece = 0; piece < 4; piece += 1) {
    await db.query(
      `insert into public.puzzle_pieces
         (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
       values ($1, $2, $3, $4, 0, 0, 50, 50)`,
      [stageId, piece, Math.floor(piece / 2), piece % 2]
    );
  }

  const activated = await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [
    roomId,
    hostId,
  ]);
  const sessionId = activated.rows[0].result.sessionId;
  check("sq_activate_room creates the session", Number(sessionId) > 0);
  check(
    "sq_activate_room seeds one progress row per team and stage",
    (await count(db, `select count(*) from public.team_stage_progress where session_id = ${sessionId}`)) === 1
  );

  const drawn = await db.query("select public.sq_draw_card('ABC123', $1::bigint, $2) as result", [
    playerRowId,
    "hash-player",
  ]);
  const drawResult = drawn.rows[0].result;
  check("sq_draw_card claims a card", Number(drawResult.claimId) > 0 && Boolean(drawResult.card?.title));
  check("H1: draw payload has no answer", !("answer" in drawResult.card));
  const decoy = await db.query(
    `select public.sq_public_card(c) as card from public.cards c where c.id = (
       select id from public.cards where story_id = $1 limit 1)`,
    [storyId]
  );
  await db.query(`update public.cards set card_type = 'distractor' where id = $1`, [decoy.rows[0].card.id]);
  const masked = await db.query("select public.sq_public_card(c) as card from public.cards c where c.id = $1", [decoy.rows[0].card.id]);
  check("a decoy's card type does not give it away", masked.rows[0].card.cardType === "information");
  await db.query(`update public.cards set card_type = 'information' where id = $1`, [decoy.rows[0].card.id]);
  check(
    "H1: draw payload has no educational explanation",
    !("educational_explanation" in drawResult.card) && !("educationalExplanation" in drawResult.card)
  );
  await expectRejected(
    db,
    "a second draw by the same player is rejected",
    `select public.sq_draw_card('ABC123', ${playerRowId}, 'hash-player')`,
    "CLAIM_ACTIVE"
  );
  await expectRejected(
    db,
    "a draw with a wrong guest session is rejected",
    `select public.sq_draw_card('ABC123', ${playerRowId}, 'not-the-session')`,
    "INVALID_PLAYER_SESSION"
  );

  const claimedAt = await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [
    drawResult.claimId,
    playerRowId,
    "hash-player",
  ]);
  const placed = claimedAt.rows[0].result;
  check("placing the stage card is correct", placed.correct === true && placed.completed === false);
  check("correct placement scores once", Number(placed.score) === 1);
  check(
    "correct placement reveals the next puzzle piece",
    Number(placed.revealedPieces) === 1 && Number(placed.puzzlePiece?.pieceIndex) === 0
  );

  const replay = await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [
    drawResult.claimId,
    playerRowId,
    "hash-player",
  ]);
  check("H3: replaying a placement is idempotent", replay.rows[0].result.alreadyProcessed === true);
  check(
    "H3: a duplicate placement does not score twice",
    Number(replay.rows[0].result.score) === 1 &&
      (await count(
        db,
        `select count(*) from public.score_ledger where session_id = ${sessionId} and event_type = 'correct_card'`
      )) === 1
  );
  check(
    "H3: a duplicate placement does not reveal a second piece",
    (await count(
      db,
      `select count(*) from public.team_puzzle_discoveries where session_id = ${sessionId}`
    )) === 1
  );

  // A distractor on the active stage must be scored as wrong.
  const distractor = await db.query(
    `insert into public.cards (story_id, stage_id, title, body, is_distractor, answer, educational_explanation)
     values ($1, $2, 'Distractor', 'Body', true, 'Grace', 'Grace alone saves.') returning id`,
    [storyId, stageId]
  );
  const wrongClaim = await db.query(
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
     values ($1, $2, $3, $4, 'claimed', 'probe-card', 'probe-team') returning id`,
    [sessionId, distractor.rows[0].id, teamId, playerRowId]
  );
  const wrong = await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [
    wrongClaim.rows[0].id,
    playerRowId,
    "hash-player",
  ]);
  check("a distractor placement is scored as wrong", wrong.rows[0].result.correct === false);
  check(
    "a wrong placement subtracts the penalty but never goes negative",
    Number(wrong.rows[0].result.score) === 0
  );

  // Authorised reveal: the answer is only returned by the submit call, and a
  // distractor with matching text must not score.
  const distractorClaim = await db.query(
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
     values ($1, $2, $3, $4, 'claimed', 'reveal-card', 'reveal-team') returning id`,
    [sessionId, distractor.rows[0].id, teamId, playerRowId]
  );
  const distractorSubmit = await db.query(
    "select public.sq_submit_answer($1::bigint, $2::bigint, $3, $4) as result",
    [distractorClaim.rows[0].id, playerRowId, "hash-player", "grace"]
  );
  check(
    "a distractor is never scored as correct, even with matching answer text",
    distractorSubmit.rows[0].result.correct === false
  );
  check(
    "authorised answer submission reveals the stored answer",
    distractorSubmit.rows[0].result.expectedAnswer === "Grace" &&
      distractorSubmit.rows[0].result.educationalExplanation === "Grace alone saves."
  );

  const answerable = await db.query(
    `insert into public.cards (story_id, stage_id, title, body, answer, educational_explanation)
     values ($1, $2, 'Answerable', 'Body', 'Grace', 'Grace alone saves.') returning id`,
    [storyId, stageId]
  );
  const answerClaim = await db.query(
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
     values ($1, $2, $3, $4, 'claimed', 'answer-card', 'answer-team') returning id`,
    [sessionId, answerable.rows[0].id, teamId, playerRowId]
  );
  const submitted = await db.query(
    "select public.sq_submit_answer($1::bigint, $2::bigint, $3, $4) as result",
    [answerClaim.rows[0].id, playerRowId, "hash-player", "grace"]
  );
  check(
    "a case-insensitive correct answer is accepted and scored",
    submitted.rows[0].result.correct === true && Number(submitted.rows[0].result.score) === 1
  );
  const resubmitted = await db.query(
    "select public.sq_submit_answer($1::bigint, $2::bigint, $3, $4) as result",
    [answerClaim.rows[0].id, playerRowId, "hash-player", "grace"]
  );
  check(
    "H3: resubmitting the same answer does not score again",
    resubmitted.rows[0].result.alreadyProcessed === true &&
      Number(resubmitted.rows[0].result.score) === 1
  );

  // H3 across stage completion: once a stage is finished no team has an
  // "active stage", so a late retry must still resolve idempotently instead of
  // failing (or, worse, scoring again).
  await db.exec(`
    update public.team_stage_progress
    set revealed_pieces = total_pieces, status = 'completed', completed_at = now()
    where session_id = ${sessionId}
  `);
  const replayAfterCompletion = await db.query(
    "select public.sq_place_card($1::bigint, $2::bigint, $3) as result",
    [drawResult.claimId, playerRowId, "hash-player"]
  );
  check(
    "H3: a replay after the stage completed is still idempotent",
    replayAfterCompletion.rows[0].result.alreadyProcessed === true
  );

  // =========================================================================
  // Card categories and per-stage category limits
  // =========================================================================
  await resetRole(db);

  const categories = await db.query(
    "select id, code, name_ar, name_en, color from public.card_categories order by display_order"
  );
  check(
    "the four default categories are seeded",
    categories.rows.length === 4 &&
      ["PRAYER", "SITUATION", "RESPONSE", "PRESENT"].every(code =>
        categories.rows.some(row => row.code === code)
      ),
    categories.rows.map(row => row.code).join(", ")
  );
  check(
    "categories carry the documented colours and Arabic names",
    categories.rows.find(row => row.code === "PRAYER")?.color === "#8B5CF6" &&
      categories.rows.find(row => row.code === "SITUATION")?.color === "#3B82F6" &&
      categories.rows.find(row => row.code === "RESPONSE")?.color === "#10B981" &&
      categories.rows.find(row => row.code === "PRESENT")?.color === "#F59E0B" &&
      categories.rows.every(row => row.name_ar && row.name_en)
  );

  await db.exec(`
    insert into public.card_categories (id, code, name_ar, name_en, color, icon, description, display_order)
    values
      (1, 'PRAYER', 'صلاة', 'Prayer', '#8B5CF6', 'hands-praying', 'كروت الصلاة والتواصل مع الله.', 1),
      (2, 'SITUATION', 'موقف', 'Situation', '#3B82F6', 'compass', 'كروت المواقف والأحداث التي نتأملها.', 2),
      (3, 'RESPONSE', 'استجابة', 'Response', '#10B981', 'message-circle', 'كروت الاستجابة والقرارات العملية.', 3),
      (4, 'PRESENT', 'حاضرا', 'Present', '#F59E0B', 'calendar-clock', 'كروت الحاضر والتطبيق اليومي.', 4)
    on conflict (code) do nothing;
    select setval(
      pg_get_serial_sequence('public.card_categories', 'id'),
      greatest(coalesce((select max(id) from public.card_categories), 1), 1),
      exists (select 1 from public.card_categories)
    );
  `);
  check(
    "category seeding is repeatable without overwriting or duplicating rows",
    (await count(db, "select count(*) from public.card_categories")) === 4
  );
  const nextCategoryId = await db.query("select nextval(pg_get_serial_sequence('public.card_categories', 'id')) as id");
  check("category identity sequence advances beyond seeded ids", Number(nextCategoryId.rows[0].id) > 4);

  await expectRejected(
    db,
    "a card without a category is rejected",
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     values (${storyId}, ${stageId}, 'No category', 'Body', null)`,
    "not-null"
  );
  await expectRejected(
    db,
    "a card with an unknown category is rejected",
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     values (${storyId}, ${stageId}, 'Bad category', 'Body', 9999)`,
    "foreign key"
  );

  const prayer = categories.rows.find(row => row.code === "PRAYER");
  const situation = categories.rows.find(row => row.code === "SITUATION");

  const catStory = await db.query(
    `insert into public.stories (slug, title, created_by) values ('category-probe', 'Category probe', $1) returning id`,
    [adminId]
  );
  const catStoryId = catStory.rows[0].id;
  const catStage1 = await db.query(
    `insert into public.story_stages (story_id, stage_number, title, image_path)
     values ($1, 1, 'Stage One', '/art/one.jpg') returning id`,
    [catStoryId]
  );
  const catStage1Id = catStage1.rows[0].id;
  const catStage2 = await db.query(
    `insert into public.story_stages (story_id, stage_number, title, image_path)
     values ($1, 2, 'Stage Two', '/art/two.jpg') returning id`,
    [catStoryId]
  );
  const catStage2Id = catStage2.rows[0].id;

  const prayerCards = await db.query(
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     select $1, $2, 'Prayer ' || series, 'Body', $3 from generate_series(1, 4) as series returning id`,
    [catStoryId, catStage1Id, prayer.id]
  );
  const situationCard = await db.query(
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     values ($1, $2, 'Situation one', 'Body', $3) returning id`,
    [catStoryId, catStage1Id, situation.id]
  );
  await db.query(
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     values ($1, $2, 'Stage two card', 'Body', $3)`,
    [catStoryId, catStage2Id, prayer.id]
  );
  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces)
     values ($1, 2, 2, 4), ($2, 2, 2, 4)`,
    [catStage1Id, catStage2Id]
  );
  for (const [stage, count] of [[catStage1Id, 4], [catStage2Id, 4]]) {
    for (let piece = 0; piece < count; piece += 1) {
      await db.query(
        `insert into public.puzzle_pieces
           (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
         values ($1, $2, $3, $4, 0, 0, 50, 50)`,
        [stage, piece, Math.floor(piece / 2), piece % 2]
      );
    }
  }

  // exact stage: 2 required, 3 allowed. The third prayer is only accepted once
  // the stage switches to "maximum", proving required != max.
  await db.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, $2, 2, 3)`,
    [catStage1Id, prayer.id]
  );
  await db.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, $2, 1, 2)`,
    [catStage1Id, situation.id]
  );
  await db.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, $2, 5, 6)`,
    [catStage2Id, prayer.id]
  );
  const stage1Limits = await db.query(
    "select category_id, required_count, max_count from public.stage_category_limits where stage_id = $1 order by category_id",
    [catStage1Id]
  );
  const stage2Limits = await db.query(
    "select category_id, required_count, max_count from public.stage_category_limits where stage_id = $1 order by category_id",
    [catStage2Id]
  );
  check("stage category limits are stored", stage1Limits.rows.length === 2);
  check(
    "each stage has independent limits",
    Number(stage1Limits.rows.find(row => Number(row.category_id) === Number(prayer.id)).required_count) === 2 &&
      Number(stage2Limits.rows[0].required_count) === 5
  );
  await expectRejected(
    db,
    "a category cannot be configured twice for one stage",
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values (${catStage1Id}, ${prayer.id}, 1, 1)`,
    "duplicate key"
  );
  await expectRejected(
    db,
    "a maximum below the required count is rejected",
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values (${catStage1Id}, ${categories.rows.find(row => row.code === "RESPONSE").id}, 4, 2)`,
    "check constraint"
  );

  // Publishing guard: stage 2 promises 5 prayer cards but only one is eligible.
  await expectRejected(
    db,
    "publishing is blocked when a category has too few eligible cards",
    `update public.stories set status = 'published' where id = ${catStoryId}`,
    "enough cards"
  );
  await db.query(
    `update public.stage_category_limits set required_count = 1, max_count = 1
     where stage_id = $1 and category_id = $2`,
    [catStage2Id, prayer.id]
  );
  await db.exec(`update public.stories set status = 'published' where id = ${catStoryId}`);
  check("publishing succeeds once every category has enough eligible cards", true);

  // ---- Gameplay: capacity, mode, idempotency ------------------------------
  const catRoom = await db.query(
    `insert into public.game_rooms (code, name, story_id, host_id, status, max_players, team_count, players_per_team)
     values ('CAT123', 'Category room', $1, $2, 'lobby', 8, 2, 4) returning id`,
    [catStoryId, hostId]
  );
  const catRoomId = catRoom.rows[0].id;
  const catTeams = await db.query(
    `insert into public.room_teams (room_id, name, color, max_players)
     values ($1, 'Gold', 'gold', 4), ($1, 'Teal', 'teal', 4) returning id, name`,
    [catRoomId]
  );
  const catTeam1 = catTeams.rows.find(row => row.name === "Gold").id;
  const catPlayer = await db.query(
    `insert into public.room_players (room_id, team_id, profile_id, display_name, guest_session_hash)
     values ($1, $2, $3, 'Category player', 'hash-category') returning id`,
    [catRoomId, catTeam1, playerId]
  );
  const catPlayerId = catPlayer.rows[0].id;
  const catActivated = await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [
    catRoomId,
    hostId,
  ]);
  const catSessionId = catActivated.rows[0].result.sessionId;

  const claimFor = async cardId => {
    const suffix = Math.random().toString(36).slice(2, 8);
    const row = await db.query(
      `insert into public.card_claims
         (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
       values ($1, $2::bigint, $3::bigint, $4::bigint, 'claimed', $5, $6) returning id`,
      [catSessionId, cardId, catTeam1, catPlayerId, `cat:${cardId}:${suffix}`, `cat-team:${suffix}`]
    );
    return row.rows[0].id;
  };
  const placeWith = claimId =>
    db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [
      claimId,
      catPlayerId,
      "hash-category",
    ]);
  const categoryCount = async categoryId =>
    Number(
      (
        await db.query(
          `select coalesce(sum(accepted_count), 0)::int as total from public.game_stage_category_progress
           where game_room_id = $1 and team_id = $2 and category_id = $3`,
          [catRoomId, catTeam1, categoryId]
        )
      ).rows[0].total
    );

  const claim1 = await claimFor(prayerCards.rows[0].id);
  const place1 = (await placeWith(claim1)).rows[0].result;
  check("a category card is accepted and counted", place1.accepted === true && Number(place1.acceptedCount) === 1);
  check("the accepted card increments only its own category", (await categoryCount(prayer.id)) === 1);
  check("other categories stay at zero", (await categoryCount(situation.id)) === 0);

  const place2 = (await placeWith(await claimFor(prayerCards.rows[1].id))).rows[0].result;
  check("a second card fills the required count", Number(place2.acceptedCount) === 2);
  check("the stage is not complete while another category is unmet", place2.completed === false);

  const claim3 = await claimFor(prayerCards.rows[2].id);
  const place3 = (await placeWith(claim3)).rows[0].result;
  check(
    "an exact stage rejects a card beyond the required count",
    place3.rejected === "CATEGORY_FULL" && place3.accepted === false,
    JSON.stringify({ rejected: place3.rejected, accepted: place3.accepted })
  );
  const returnedClaim = await db.query("select status from public.card_claims where id = $1", [claim3]);
  check("a rejected card returns to the shared deck", returnedClaim.rows[0].status === "returned");
  const rejectedLedger = await db.query(
    `select count(*)::int as total from public.score_ledger where event_type = 'correct_card' and session_id = $1`,
    [catSessionId]
  );
  check("a rejected card scores nothing", Number(rejectedLedger.rows[0].total) === 2);

  await db.exec(`update public.story_stages set completion_mode = 'maximum' where id = ${catStage1Id}`);
  const place3b = (await placeWith(await claimFor(prayerCards.rows[2].id))).rows[0].result;
  check(
    "a maximum stage accepts up to its maximum",
    place3b.accepted === true && Number(place3b.acceptedCount) === 3,
    JSON.stringify({ accepted: place3b.accepted, count: place3b.acceptedCount })
  );
  const place4 = (await placeWith(await claimFor(prayerCards.rows[3].id))).rows[0].result;
  check(
    "no category can exceed its maximum",
    place4.rejected === "CATEGORY_FULL" && (await categoryCount(prayer.id)) === 3,
    JSON.stringify({ rejected: place4.rejected, count: await categoryCount(prayer.id) })
  );

  const placeSituation = (await placeWith(await claimFor(situationCard.rows[0].id))).rows[0].result;
  check("a different category stays available", placeSituation.accepted === true);
  check("the stage completes once every required category is met", placeSituation.completed === true);

  const replay1 = (await placeWith(claim1)).rows[0].result;
  check("replaying an accepted card is idempotent", replay1.alreadyProcessed === true);
  const acceptedRows = await db.query(
    "select count(*)::int as total from public.accepted_stage_cards where game_room_id = $1",
    [catRoomId]
  );
  check("each accepted card is recorded exactly once", Number(acceptedRows.rows[0].total) === 4);
  const correctRows = await db.query(
    `select count(*)::int as total from public.score_ledger where session_id = $1 and event_type = 'correct_card'`,
    [catSessionId]
  );
  check("repeated submissions award no extra points", Number(correctRows.rows[0].total) === 4);
  await expectRejected(
    db,
    "the same card cannot be accepted twice by one team",
    `insert into public.accepted_stage_cards
       (game_room_id, team_id, stage_id, card_id, category_id, player_id, idempotency_key)
     values (${catRoomId}, ${catTeam1}, ${catStage1Id}, ${prayerCards.rows[0].id}, ${prayer.id}, ${catPlayerId}, 'duplicate-probe')`,
    "duplicate key"
  );
  const otherTeamProgress = await db.query(
    `select count(*)::int as total from public.game_stage_category_progress
     where game_room_id = $1 and team_id <> $2`,
    [catRoomId, catTeam1]
  );
  check("category counters are scoped to the team", Number(otherTeamProgress.rows[0].total) === 0);

  // ---- Independent team decks ---------------------------------------------
  // A card Gold placed is still in Teal's deck: draw it for Teal and accept it.
  const catTeam2 = catTeams.rows.find(row => row.name === "Teal").id;
  const tealPlayer = await db.query(
    `insert into public.room_players (room_id, team_id, display_name, guest_session_hash)
     values ($1, $2, 'Teal player', 'hash-teal') returning id`,
    [catRoomId, catTeam2]
  );
  const tealPlayerId = tealPlayer.rows[0].id;
  const sharedCardId = prayerCards.rows[0].id;
  const parked = await db.query(
    `update public.cards set active = false
     where story_id = $1 and id <> $2 and active returning id`,
    [catStoryId, sharedCardId]
  );
  const tealDraw = (
    await db.query("select public.sq_draw_card('CAT123', $1::bigint, 'hash-teal') as result", [tealPlayerId])
  ).rows[0].result;
  check(
    "a card one team placed is still in another team's deck",
    String(tealDraw.card?.id) === String(sharedCardId),
    JSON.stringify(tealDraw)
  );
  const tealPlace = (
    await db.query("select public.sq_place_card($1::bigint, $2::bigint, 'hash-teal') as result", [
      tealDraw.claimId,
      tealPlayerId,
    ])
  ).rows[0].result;
  check("another team can accept the same card", tealPlace.accepted === true, JSON.stringify(tealPlace));
  await expectRejected(
    db,
    "a team's deck no longer holds a card it placed",
    `select public.sq_draw_card('CAT123', ${tealPlayerId}, 'hash-teal')`,
    "DECK_EMPTY"
  );
  if (parked.rows.length) {
    await db.query("update public.cards set active = true where id = any($1::bigint[])", [
      parked.rows.map(row => row.id),
    ]);
  }

  const cardEntry = await db.query(
    "select public.sq_submit_stage_card($1::bigint, $2::bigint, $3::bigint, $4) as result",
    [catRoomId, catPlayerId, prayerCards.rows[0].id, "idem-probe"]
  );
  check(
    "submit_stage_card reports the settled card without scoring again",
    cardEntry.rows[0].result.alreadyProcessed === true
  );

  // ---- Shared story deck and one piece per correct card -------------------
  const deckStory = (
    await db.query(
      `insert into public.stories (slug, title, created_by) values ('shared-deck', 'Shared deck', $1) returning id`,
      [adminId]
    )
  ).rows[0].id;
  const deckStages = (
    await db.query(
      `insert into public.story_stages (story_id, stage_number, title)
       values ($1, 1, 'First'), ($1, 2, 'Second') returning id, stage_number`,
      [deckStory]
    )
  ).rows;
  const firstStage = deckStages.find(row => Number(row.stage_number) === 1).id;
  const secondStage = deckStages.find(row => Number(row.stage_number) === 2).id;
  // Stage one: seven correct cards; stage two: two correct cards and a distractor.
  await db.query(
    `insert into public.cards (story_id, stage_id, title, body)
     select $1, $2, 'First ' || n, 'Body' from generate_series(1, 7) as n`,
    [deckStory, firstStage]
  );
  const secondCards = (
    await db.query(
      `insert into public.cards (story_id, stage_id, title, body, is_distractor)
       values ($1, $2, 'Second 1', 'Body', false), ($1, $2, 'Second 2', 'Body', false),
              ($1, $2, 'Second decoy', 'Body', true) returning id`,
      [deckStory, secondStage]
    )
  ).rows.map(row => row.id);
  // Stage two had a 3x3 grid that a finished game discovered a piece of.
  for (let piece = 0; piece < 9; piece += 1) {
    await db.query(
      `insert into public.puzzle_pieces
         (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
       values ($1, $2, $3, $4, 0, 0, 33, 33)`,
      [secondStage, piece, Math.floor(piece / 3), piece % 3]
    );
  }
  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values ($1, 3, 3, 9)`,
    [secondStage]
  );
  const oldRoom = (
    await db.query(
      `insert into public.game_rooms (code, name, story_id, host_id, status) values ('OLD001', 'Old', $1, $2, 'completed') returning id`,
      [deckStory, hostId]
    )
  ).rows[0].id;
  const oldTeam = (
    await db.query(`insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Old', 'gold', 4) returning id`, [oldRoom])
  ).rows[0].id;
  const oldSession = (
    await db.query(`insert into public.game_sessions (room_id, status) values ($1, 'completed') returning id`, [oldRoom])
  ).rows[0].id;
  const lastPiece = (
    await db.query(`select id from public.puzzle_pieces where stage_id = $1 and piece_index = 8`, [secondStage])
  ).rows[0].id;
  await db.query(
    `insert into public.team_puzzle_discoveries (session_id, team_id, stage_id, piece_id, idempotency_key)
     values ($1, $2, $3, $4, 'old-discovery')`,
    [oldSession, oldTeam, secondStage, lastPiece]
  );

  check(
    "a stage's correct-card count is its piece target",
    Number((await db.query("select public.sq_stage_target_pieces($1::bigint) as n", [firstStage])).rows[0].n) === 7 &&
      Number((await db.query("select public.sq_stage_target_pieces($1::bigint) as n", [secondStage])).rows[0].n) === 2
  );

  const deckRoom = (
    await db.query(
      `insert into public.game_rooms (code, name, story_id, host_id, status) values ('DECK01', 'Deck', $1, $2, 'lobby') returning id`,
      [deckStory, hostId]
    )
  ).rows[0].id;
  const deckTeams = (
    await db.query(
      `insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Gold', 'gold', 4), ($1, 'Teal', 'teal', 4) returning id, name`,
      [deckRoom]
    )
  ).rows;
  const goldDeckTeam = deckTeams.find(row => row.name === "Gold").id;
  const tealDeckTeam = deckTeams.find(row => row.name === "Teal").id;
  const goldDeckPlayer = (
    await db.query(
      `insert into public.room_players (room_id, team_id, display_name, guest_session_hash) values ($1, $2, 'Gold', 'hash-gold-deck') returning id`,
      [deckRoom, goldDeckTeam]
    )
  ).rows[0].id;
  const tealDeckPlayer = (
    await db.query(
      `insert into public.room_players (room_id, team_id, display_name, guest_session_hash) values ($1, $2, 'Teal', 'hash-teal-deck') returning id`,
      [deckRoom, tealDeckTeam]
    )
  ).rows[0].id;
  const deckSession = (await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [deckRoom, hostId]))
    .rows[0].result.sessionId;

  const firstPieces = await db.query(
    `select row_index, column_index, x_percent, width_percent from public.puzzle_pieces
     where stage_id = $1 and retired_at is null order by piece_index`,
    [firstStage]
  );
  const rowsOfFirst = new Map();
  for (const row of firstPieces.rows) rowsOfFirst.set(row.row_index, (rowsOfFirst.get(row.row_index) ?? 0) + 1);
  check(
    "starting a game cuts each picture into one piece per correct card",
    firstPieces.rows.length === 7 && [...rowsOfFirst.values()].join(",") === "4,3",
    JSON.stringify([...rowsOfFirst])
  );
  const secondLive = await count(db, `select count(*) from public.puzzle_pieces where stage_id = ${secondStage} and retired_at is null`);
  const secondRetired = await count(db, `select count(*) from public.puzzle_pieces where stage_id = ${secondStage} and retired_at is not null`);
  check("surplus pieces are retired, never deleted", secondLive === 2 && secondRetired === 7);
  check(
    "a finished game keeps its discoveries",
    (await count(db, `select count(*) from public.team_puzzle_discoveries where session_id = ${oldSession}`)) === 1
  );
  check(
    "the progress counts the live pieces",
    (await count(
      db,
      `select count(*) from public.team_stage_progress
       where session_id = ${deckSession} and ((stage_id = ${firstStage} and total_pieces = 7) or (stage_id = ${secondStage} and total_pieces = 2))`
    )) === 4
  );
  const config = await db.query("select grid_rows, grid_columns, total_pieces from public.stage_puzzle_configs where stage_id = $1", [
    firstStage,
  ]);
  check(
    "the stored grid describes the cut",
    config.rows[0].grid_rows === 2 && config.rows[0].grid_columns === 4 && config.rows[0].total_pieces === 7
  );

  // A running game keeps its board even if an editor adds a card.
  await db.query(`insert into public.cards (story_id, stage_id, title, body) values ($1, $2, 'First 8', 'Body')`, [
    deckStory,
    firstStage,
  ]);
  check(
    "a running game's picture is not re-cut",
    Number((await db.query("select public.sq_sync_stage_puzzle($1::bigint) as n", [firstStage])).rows[0].n) === 7 &&
      (await count(db, `select count(*) from public.puzzle_pieces where stage_id = ${firstStage} and retired_at is null`)) === 7
  );

  // The deck holds every card of the story, from every stage.
  const seenCards = new Set();
  const drawFor = async (playerId, hash) =>
    (await db.query("select public.sq_draw_card('DECK01', $1::bigint, $2) as result", [playerId, hash])).rows[0].result;
  const returnClaim = claimId =>
    db.query(
      `update public.card_claims set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
       where id = $1`,
      [claimId]
    );
  let sample = null;
  for (let attempt = 0; attempt < 80 && !secondCards.every(id => seenCards.has(String(id))); attempt += 1) {
    const result = await drawFor(goldDeckPlayer, "hash-gold-deck");
    sample = result.card;
    seenCards.add(String(result.card.id));
    await returnClaim(result.claimId);
  }
  check("the deck mixes the cards of every stage", secondCards.every(id => seenCards.has(String(id))), [...seenCards].join(","));
  check(
    "a drawn card shows its category but not its stage or whether it is a decoy",
    sample && "categoryId" in sample && !("stageId" in sample) && !("isDistractor" in sample) && !("answer" in sample),
    JSON.stringify(sample)
  );

  // A card held by one team is out of everyone else's reach until returned.
  const parkedDeck = await db.query(
    `update public.cards set active = false where story_id = $1 and id <> $2 and active returning id`,
    [deckStory, secondCards[0]]
  );
  const goldHolds = await drawFor(goldDeckPlayer, "hash-gold-deck");
  check("the only card left is drawn", String(goldHolds.card.id) === String(secondCards[0]));
  await expectRejected(
    db,
    "another team cannot draw a card that is being held",
    `select public.sq_draw_card('DECK01', ${tealDeckPlayer}, 'hash-teal-deck')`,
    "DECK_EMPTY"
  );
  await expectRejected(
    db,
    "the database refuses two holders of one card",
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
     values (${deckSession}, ${secondCards[0]}, ${tealDeckTeam}, ${tealDeckPlayer}, 'claimed',
             'session:${deckSession}:card:${secondCards[0]}', 'probe-shared')`,
    "duplicate key"
  );
  await returnClaim(goldHolds.claimId);
  const tealGets = await drawFor(tealDeckPlayer, "hash-teal-deck");
  check("a returned card can be drawn by another team", String(tealGets.card.id) === String(secondCards[0]));

  // A card of another stage is drawable, and placing it is a mistake.
  const wrongStage = (
    await db.query("select public.sq_place_card($1::bigint, $2::bigint, 'hash-teal-deck') as result", [
      tealGets.claimId,
      tealDeckPlayer,
    ])
  ).rows[0].result;
  check("placing a card of another stage is scored as wrong", wrongStage.correct === false, JSON.stringify(wrongStage));
  await db.query("update public.cards set active = true where id = any($1::bigint[])", [parkedDeck.rows.map(row => row.id)]);

  // ---- Stage groups: one group per stage ----------------------------------
  await expectRejected(
    db,
    "a room's play mode is 'teams' or 'stages'",
    `insert into public.game_rooms (code, name, story_id, host_id, play_mode) values ('BADMOD', 'Bad', ${deckStory}, '${hostId}', 'bogus')`,
    "game_rooms_play_mode_check"
  );
  check(
    "existing rooms keep the 'teams' mode and stories start manually",
    (await count(db, `select count(*) from public.game_rooms where play_mode <> 'teams'`)) === 0 &&
      (await count(db, `select count(*) from public.stories where auto_start`)) === 0
  );
  const [catX, catY] = (await db.query("select id from public.card_categories order by display_order limit 2")).rows.map(row => row.id);
  const groupStory = (
    await db.query(
      `insert into public.stories (slug, title, created_by, auto_start) values ('stage-groups', 'Stage groups', $1, true) returning id`,
      [adminId]
    )
  ).rows[0].id;
  const groupStages = (
    await db.query(
      `insert into public.story_stages (story_id, stage_number, title)
       values ($1, 1, 'A'), ($1, 2, 'B'), ($1, 3, 'C') returning id, title`,
      [groupStory]
    )
  ).rows;
  const stageOf = title => groupStages.find(row => row.title === title).id;
  const groupCard = async (stage, title, category) =>
    (
      await db.query(
        `insert into public.cards (story_id, stage_id, title, body, category_id) values ($1, $2, $3, 'Body', $4) returning id`,
        [groupStory, stageOf(stage), title, category]
      )
    ).rows[0].id;
  const a1 = await groupCard("A", "a1", catX);
  const a2 = await groupCard("A", "a2", catY);
  const b1 = await groupCard("B", "b1", catX);
  const b2 = await groupCard("B", "b2", catY);
  await groupCard("C", "c1", catY);
  await db.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, $2, 1, 1), ($1, $3, 1, 1)`,
    [stageOf("B"), catX, catY]
  );
  const groupRoom = (
    await db.query(
      `insert into public.game_rooms (code, name, story_id, host_id, status, play_mode, team_count)
       values ('STAGE1', 'Stages', $1, $2, 'lobby', 'stages', 3) returning id`,
      [groupStory, hostId]
    )
  ).rows[0].id;
  const groupTeams = (
    await db.query(
      `insert into public.room_teams (room_id, name, color, max_players, assigned_stage_id)
       values ($1, 'A', 'gold', 4, $2), ($1, 'B', 'teal', 4, $3), ($1, 'C', 'blue', 4, $4) returning id, name`,
      [groupRoom, stageOf("A"), stageOf("B"), stageOf("C")]
    )
  ).rows;
  const groupTeam = name => groupTeams.find(row => row.name === name).id;
  const groupPlayer = async name =>
    (
      await db.query(
        `insert into public.room_players (room_id, team_id, display_name, guest_session_hash) values ($1, $2, $3, $4) returning id`,
        [groupRoom, groupTeam(name), `Player ${name}`, `hash-stage-${name}`]
      )
    ).rows[0].id;
  const playerA = await groupPlayer("A");
  const playerB = await groupPlayer("B");
  const groupActivation = (await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [groupRoom, hostId]))
    .rows[0].result;
  const groupSession = groupActivation.sessionId;
  const groupProgress = await db.query(
    `select team_id, stage_id, status from public.team_stage_progress where session_id = $1 order by team_id`,
    [groupSession]
  );
  check(
    "each group with players plays only its own stage, from the start",
    groupProgress.rows.length === 2 &&
      groupProgress.rows.every(row => row.status === "playing") &&
      String(groupProgress.rows[0].stage_id) === String(stageOf("A")) &&
      String(groupProgress.rows[1].stage_id) === String(stageOf("B")),
    JSON.stringify(groupProgress.rows)
  );

  const drawUntil = async (playerId, name, cardId) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = (
        await db.query("select public.sq_draw_card('STAGE1', $1::bigint, $2) as result", [playerId, `hash-stage-${name}`])
      ).rows[0].result;
      if (String(result.card.id) === String(cardId)) return result.claimId;
      await returnClaim(result.claimId);
    }
    throw new Error(`card ${cardId} never drawn`);
  };
  const placeGroup = async (claimId, playerId, name) =>
    (
      await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [claimId, playerId, `hash-stage-${name}`])
    ).rows[0].result;
  const drawnBy = async (playerId, name, times) => {
    const seen = new Set();
    for (let attempt = 0; attempt < times; attempt += 1) {
      const result = (
        await db.query("select public.sq_draw_card('STAGE1', $1::bigint, $2) as result", [playerId, `hash-stage-${name}`])
      ).rows[0].result;
      seen.add(String(result.card.id));
      await returnClaim(result.claimId);
    }
    return seen;
  };

  const placedB1 = await placeGroup(await drawUntil(playerB, "B", b1), playerB, "B");
  check("a card placed on its own stage scores", placedB1.correct === true && placedB1.accepted === true, JSON.stringify(placedB1));
  const seenByA = await drawnBy(playerA, "A", 40);
  check("a placed card leaves the library of every group", !seenByA.has(String(b1)), [...seenByA].join(","));
  const seenByB = await drawnBy(playerB, "B", 40);
  check(
    "a filled category leaves the library of that stage's group",
    !seenByB.has(String(a1)) && seenByB.has(String(a2)) && seenByB.has(String(b2)),
    [...seenByB].join(",")
  );
  check("other groups still draw the filled category", seenByA.has(String(a1)), [...seenByA].join(","));

  await placeGroup(await drawUntil(playerA, "A", a1), playerA, "A");
  const finishA = await placeGroup(await drawUntil(playerA, "A", a2), playerA, "A");
  check("a group completes its stage on its own cards", finishA.completed === true, JSON.stringify(finishA));
  const bonusRows = async () =>
    (
      await db.query(
        `select team_id, player_id, points_delta from public.score_ledger where session_id = $1 and event_type = 'finish_bonus'`,
        [groupSession]
      )
    ).rows;
  const afterA = await bonusRows();
  check(
    "the first group to finish earns a point per group still playing",
    afterA.length === 1 && String(afterA[0].team_id) === String(groupTeam("A")) && afterA[0].player_id === null && afterA[0].points_delta === 1,
    JSON.stringify(afterA)
  );
  check(
    "every player of the finished group earns the stage bonus",
    (await count(
      db,
      `select count(*) from public.score_ledger where session_id = ${groupSession} and event_type = 'stage_completion' and player_id = ${playerA}`
    )) === 1
  );
  await expectRejected(
    db,
    "a finished group draws no more cards",
    `select public.sq_draw_card('STAGE1', ${playerA}, 'hash-stage-A')`,
    "TEAM_COMPLETED"
  );
  const finishB = await placeGroup(await drawUntil(playerB, "B", b2), playerB, "B");
  check("the last group's card ends the game", finishB.storyCompleted === true, JSON.stringify(finishB));
  check("the last group to finish earns no finish bonus", (await bonusRows()).length === 1);
  check(
    "an empty group does not hold the game open",
    (await count(db, `select count(*) from public.game_rooms where id = ${groupRoom} and status = 'completed'`)) === 1
  );

  // ---- Independent player cards, shared team progress ---------------------
  const soloStory = (
    await db.query(`insert into public.stories (slug, title, created_by) values ('player-cards', 'Player cards', $1) returning id`, [adminId])
  ).rows[0].id;
  const soloStage = (
    await db.query(`insert into public.story_stages (story_id, stage_number, title) values ($1, 1, 'Only') returning id`, [soloStory])
  ).rows[0].id;
  const soloCards = [];
  for (const title of ["p1", "p2", "p3"]) {
    soloCards.push(
      (await db.query(`insert into public.cards (story_id, stage_id, title, body) values ($1, $2, $3, 'Body') returning id`, [soloStory, soloStage, title]))
        .rows[0].id
    );
  }
  const soloDistractors = [];
  for (const title of ["x1", "x2", "x3", "x4"]) {
    soloDistractors.push(
      (
        await db.query(
          `insert into public.cards (story_id, stage_id, title, body, is_distractor) values ($1, $2, $3, 'Body', true) returning id`,
          [soloStory, soloStage, title]
        )
      ).rows[0].id
    );
  }
  const soloRoom = (
    await db.query(
      `insert into public.game_rooms (code, name, story_id, host_id, status) values ('SOLO01', 'Player cards', $1, $2, 'lobby') returning id`,
      [soloStory, hostId]
    )
  ).rows[0].id;
  const soloTeam = (
    await db.query(`insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Gold', 'gold', 6) returning id`, [soloRoom])
  ).rows[0].id;
  const soloPlayer = async name =>
    (
      await db.query(
        `insert into public.room_players (room_id, team_id, display_name, guest_session_hash) values ($1, $2, $3, $4) returning id`,
        [soloRoom, soloTeam, `Solo ${name}`, `hash-solo-${name}`]
      )
    ).rows[0].id;
  const solo = {};
  for (const name of ["A", "B", "C", "D", "E"]) solo[name] = await soloPlayer(name);
  const soloSession = (await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [soloRoom, hostId])).rows[0]
    .result.sessionId;
  const soloDraw = async name =>
    (await db.query("select public.sq_draw_card('SOLO01', $1::bigint, $2) as result", [solo[name], `hash-solo-${name}`])).rows[0]
      .result;
  const soloPlace = async (claimId, name) =>
    (await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [claimId, solo[name], `hash-solo-${name}`]))
      .rows[0].result;
  const soloReturn = claimId =>
    db.query(
      `update public.card_claims set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now() where id = $1`,
      [claimId]
    );
  // Draws until the player holds one of `wanted`, returning everything else.
  const soloDrawOneOf = async (name, wanted) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await soloDraw(name);
      if (wanted.map(String).includes(String(result.card.id))) return result;
      await soloReturn(result.claimId);
    }
    throw new Error(`player ${name} never drew one of ${wanted.join(",")}`);
  };

  // Three teammates draw at the same time, each their own card.
  const heldA = await soloDraw("A");
  const heldB = await soloDraw("B");
  const heldC = await soloDraw("C");
  const heldCards = [heldA, heldB, heldC].map(result => String(result.card.id));
  check("teammates each draw their own card at the same time", new Set(heldCards).size === 3, heldCards.join(","));
  check(
    "each active card is reserved for the player who drew it",
    (await count(
      db,
      `select count(*) from public.card_claims where session_id = ${soloSession} and status = 'claimed'
         and active_team_key = 'session:' || session_id || ':player:' || player_id`
    )) === 3
  );
  await expectRejected(
    db,
    "a player cannot hold two cards at once",
    `select public.sq_draw_card('SOLO01', ${solo.A}, 'hash-solo-A')`,
    "CLAIM_ACTIVE"
  );
  await expectRejected(
    db,
    "a teammate cannot place another player's card",
    `select public.sq_place_card(${heldA.claimId}, ${solo.B}, 'hash-solo-B')`,
    "CLAIM_FORBIDDEN"
  );
  await expectRejected(
    db,
    "a teammate cannot answer another player's card",
    `select public.sq_submit_answer(${heldA.claimId}, ${solo.B}, 'hash-solo-B', 'anything')`,
    "CLAIM_FORBIDDEN"
  );
  await expectRejected(
    db,
    "the database refuses a second active reservation of the same card",
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
       values (${soloSession}, ${heldA.card.id}, ${soloTeam}, ${solo.D}, 'claimed',
               'session:${soloSession}:card:${heldA.card.id}', 'session:${soloSession}:player:${solo.D}')`,
    "card_claims_active_card_key_key"
  );
  await expectRejected(
    db,
    "the database refuses a second active card for the same player",
    `insert into public.card_claims (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
       values (${soloSession}, ${soloDistractors[3]}, ${soloTeam}, ${solo.A}, 'claimed',
               'probe-player-card', 'session:${soloSession}:player:${solo.A}')`,
    "card_claims_active_team_key_key"
  );
  await soloReturn(heldA.claimId);
  await soloReturn(heldB.claimId);
  await soloReturn(heldC.claimId);

  // A disconnected player's card goes back to the deck after three minutes;
  // a removed player's card at once. A player who left a moment ago keeps it.
  const heldByC = await soloDraw("C");
  const heldByD = await soloDraw("D");
  const heldByE = await soloDraw("E");
  await db.query(`update public.room_players set status = 'offline', last_seen_at = now() - interval '10 minutes' where id = $1`, [solo.C]);
  await db.query(`update public.room_players set status = 'removed' where id = $1`, [solo.D]);
  await db.query(`update public.room_players set status = 'offline', last_seen_at = now() - interval '30 seconds' where id = $1`, [solo.E]);
  const afterRelease = await soloDraw("A");
  const claimStatus = async claimId =>
    (await db.query("select status from public.card_claims where id = $1", [claimId])).rows[0].status;
  check("a card held by a player disconnected for minutes returns to the deck", (await claimStatus(heldByC.claimId)) === "returned");
  check("a removed player's card returns to the deck", (await claimStatus(heldByD.claimId)) === "returned");
  check("a briefly disconnected player keeps their card", (await claimStatus(heldByE.claimId)) === "claimed");
  check(
    "releasing an abandoned card costs no points",
    (await count(db, `select count(*) from public.score_ledger where session_id = ${soloSession}`)) === 0
  );
  await soloReturn(afterRelease.claimId);
  await soloReturn(heldByE.claimId);
  await db.query(`update public.room_players set status = 'playing', last_seen_at = now() where id = any($1::bigint[])`, [[solo.C, solo.E]]);

  // Shared team progress: A's correct card moves the team's puzzle; C's last
  // correct card completes the stage, and the card B still holds returns.
  const progressOf = async () =>
    (await db.query("select revealed_pieces, correct_cards, status from public.team_stage_progress where session_id = $1", [soloSession]))
      .rows[0];
  const placedA = await soloPlace((await soloDrawOneOf("A", [soloCards[0]])).claimId, "A");
  check("a player's correct card scores for them", placedA.correct === true && Number(placedA.score) === 1, JSON.stringify(placedA));
  check("a player's correct card moves the team's shared progress", Number((await progressOf()).correct_cards) === 1);
  const placedB = await soloPlace((await soloDrawOneOf("B", [soloCards[1]])).claimId, "B");
  check("a teammate's card adds to the same progress", placedB.correct === true && Number((await progressOf()).correct_cards) === 2);
  const heldByB = await soloDrawOneOf("B", soloDistractors);
  const finishC = await soloPlace((await soloDrawOneOf("C", [soloCards[2]])).claimId, "C");
  check("the team's last correct card completes the stage", finishC.completed === true, JSON.stringify(finishC));
  check(
    "a completed team's other held cards return to the deck",
    (await claimStatus(heldByB.claimId)) === "returned" &&
      (await count(db, `select count(*) from public.card_claims where session_id = ${soloSession} and status = 'claimed'`)) === 0
  );
  check(
    "the returned card is not scored",
    (await count(db, `select count(*) from public.score_ledger where session_id = ${soloSession} and player_id = ${solo.B} and event_type = 'wrong_card'`)) === 0
  );

  // ---- Returning a card, and stage order by number (20261212120000) -------
  // Stage ids and numbers disagree on purpose: the stage created first is
  // number 2. Play must still go 1 -> 2.
  const orderStory = (
    await db.query(`insert into public.stories (slug, title, created_by) values ('stage-order', 'Stage order', $1) returning id`, [adminId])
  ).rows[0].id;
  const orderStageTwo = (
    await db.query(`insert into public.story_stages (story_id, stage_number, title) values ($1, 2, 'Second') returning id`, [orderStory])
  ).rows[0].id;
  const orderStageOne = (
    await db.query(`insert into public.story_stages (story_id, stage_number, title) values ($1, 1, 'First') returning id`, [orderStory])
  ).rows[0].id;
  const orderCard = async (stage, title) =>
    (await db.query(`insert into public.cards (story_id, stage_id, title, body) values ($1, $2, $3, 'Body') returning id`, [orderStory, stage, title]))
      .rows[0].id;
  const orderCardOne = await orderCard(orderStageOne, "first");
  const orderCardTwo = await orderCard(orderStageTwo, "second");
  const orderSpare = (
    await db.query(
      `insert into public.cards (story_id, stage_id, title, body, is_distractor) values ($1, $2, 'spare', 'Body', true) returning id`,
      [orderStory, orderStageTwo]
    )
  ).rows[0].id;
  const orderRoom = (
    await db.query(
      `insert into public.game_rooms (code, name, story_id, host_id, status) values ('ORDER1', 'Stage order', $1, $2, 'lobby') returning id`,
      [orderStory, hostId]
    )
  ).rows[0].id;
  const orderTeam = (
    await db.query(`insert into public.room_teams (room_id, name, color, max_players) values ($1, 'Blue', 'blue', 6) returning id`, [orderRoom])
  ).rows[0].id;
  const orderPlayer = {};
  for (const name of ["P", "Q"]) {
    orderPlayer[name] = (
      await db.query(
        `insert into public.room_players (room_id, team_id, display_name, guest_session_hash) values ($1, $2, $3, $4) returning id`,
        [orderRoom, orderTeam, `Order ${name}`, `hash-order-${name}`]
      )
    ).rows[0].id;
  }
  const orderSession = (await db.query("select public.sq_activate_room($1::bigint, $2::uuid) as result", [orderRoom, hostId])).rows[0]
    .result.sessionId;
  const orderPlayingStage = async () =>
    (
      await db.query("select stage_id from public.team_stage_progress where session_id = $1 and status = 'playing'", [orderSession])
    ).rows.map(row => String(row.stage_id));
  const orderDraw = async name =>
    (await db.query("select public.sq_draw_card('ORDER1', $1::bigint, $2) as result", [orderPlayer[name], `hash-order-${name}`])).rows[0]
      .result;
  const orderReturn = async (claimId, name) =>
    (await db.query("select public.sq_return_card($1::bigint, $2::bigint, $3) as result", [claimId, orderPlayer[name], `hash-order-${name}`]))
      .rows[0].result;
  const orderPlace = async (claimId, name) =>
    (await db.query("select public.sq_place_card($1::bigint, $2::bigint, $3) as result", [claimId, orderPlayer[name], `hash-order-${name}`]))
      .rows[0].result;
  const orderDrawOneOf = async (name, wanted) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await orderDraw(name);
      if (String(result.card.id) === String(wanted)) return result;
      await orderReturn(result.claimId, name);
    }
    throw new Error(`player ${name} never drew card ${wanted}`);
  };

  check("the lowest stage number plays first, whatever its id", (await orderPlayingStage()).join() === String(orderStageOne));

  const orderHeldP = await orderDraw("P");
  await expectRejected(
    db,
    "a player cannot return a teammate's card",
    `select public.sq_return_card(${orderHeldP.claimId}, ${orderPlayer.Q}, 'hash-order-Q')`,
    "CLAIM_FORBIDDEN"
  );
  await expectRejected(
    db,
    "returning needs the player's own session",
    `select public.sq_return_card(${orderHeldP.claimId}, ${orderPlayer.P}, 'hash-order-Q')`,
    "INVALID_PLAYER_SESSION"
  );
  const orderReturned = await orderReturn(orderHeldP.claimId, "P");
  check("the holder returns their card", orderReturned.returned === true && orderReturned.alreadyProcessed === false);
  const orderReturnedAgain = await orderReturn(orderHeldP.claimId, "P");
  check("returning again after a lost response is a harmless success", orderReturnedAgain.alreadyProcessed === true);
  await expectRejected(
    db,
    "a returned card can no longer be placed or scored",
    `select public.sq_place_card(${orderHeldP.claimId}, ${orderPlayer.P}, 'hash-order-P')`,
    "CLAIM_RESOLVED"
  );
  check(
    "a returned card costs no points",
    (await count(db, `select count(*) from public.score_ledger where session_id = ${orderSession}`)) === 0
  );

  const orderFirstPlaced = await orderPlace((await orderDrawOneOf("P", orderCardOne)).claimId, "P");
  check("stage number 1 completes with its card", orderFirstPlaced.correct === true && orderFirstPlaced.completed === true, JSON.stringify(orderFirstPlaced));
  check("play moves on to stage number 2, not the next id", (await orderPlayingStage()).join() === String(orderStageTwo));
  const orderPlacedClaim = (
    await db.query("select id from public.card_claims where session_id = $1 and status = 'placed'", [orderSession])
  ).rows[0].id;
  await expectRejected(
    db,
    "returning a placed card is refused",
    `select public.sq_return_card(${orderPlacedClaim}, ${orderPlayer.P}, 'hash-order-P')`,
    "CLAIM_RESOLVED"
  );

  const orderHeldQ = await orderDrawOneOf("Q", orderSpare);
  const orderLastPlaced = await orderPlace((await orderDrawOneOf("P", orderCardTwo)).claimId, "P");
  check("the last stage completes the game", orderLastPlaced.completed === true && orderLastPlaced.storyCompleted === true, JSON.stringify(orderLastPlaced));
  check(
    "the finished game completes its room once",
    (await count(db, `select count(*) from public.game_rooms where id = ${orderRoom} and status = 'completed'`)) === 1 &&
      (await count(db, `select count(*) from public.score_ledger where session_id = ${orderSession} and event_type = 'story_completion'`)) === 2
  );
  check(
    "a teammate's card still in hand returns to the deck when the game ends",
    (await db.query("select status from public.card_claims where id = $1", [orderHeldQ.claimId])).rows[0].status === "returned"
  );

  // ---- Saving a puzzle layout keeps game history (20261212140000) ---------
  const discoveriesOnStageOne = () =>
    count(db, `select count(*) from public.team_puzzle_discoveries where stage_id = ${orderStageOne}`);
  const historyBefore = await discoveriesOnStageOne();
  check("the finished game discovered a piece of stage 1", historyBefore >= 1, String(historyBefore));
  const grid = [0, 1, 2, 3].map(index => ({
    piece_index: index, row_index: Math.floor(index / 2), column_index: index % 2,
    x_percent: (index % 2) * 50, y_percent: Math.floor(index / 2) * 50, width_percent: 50, height_percent: 50,
  }));
  const gridConfig = { grid_rows: 2, grid_columns: 2, total_pieces: 4 };
  const replaced = await db.query("select public.sq_replace_stage_puzzle($1::bigint, $2::jsonb, $3::jsonb) as count", [
    orderStageOne, JSON.stringify(gridConfig), JSON.stringify(grid),
  ]);
  check("a new puzzle layout is saved", Number(replaced.rows[0].count) === 4);
  check("a finished game keeps its discovered pieces", (await discoveriesOnStageOne()) === historyBefore);
  check(
    "the stage now has exactly the new pieces live, the old ones retired",
    (await count(db, `select count(*) from public.puzzle_pieces where stage_id = ${orderStageOne} and retired_at is null`)) === 4 &&
      (await count(db, `select count(*) from public.puzzle_pieces where stage_id = ${orderStageOne} and retired_at is not null`)) >= 1
  );
  check(
    "the layout's config matches its pieces",
    (await count(db, `select count(*) from public.stage_puzzle_configs where stage_id = ${orderStageOne} and total_pieces = 4 and grid_rows = 2`)) === 1
  );
  const replacedAgain = await db.query("select public.sq_replace_stage_puzzle($1::bigint, $2::jsonb, $3::jsonb) as count", [
    orderStageOne, JSON.stringify(gridConfig), JSON.stringify(grid),
  ]);
  check("saving the same layout again works (old pieces parked out of the keys)", Number(replacedAgain.rows[0].count) === 4);

  await db.query(`update public.game_rooms set status = 'active' where id = $1`, [orderRoom]);
  await db.query(`update public.game_sessions set status = 'active' where id = $1`, [orderSession]);
  await expectRejected(
    db,
    "a running game's puzzle cannot be changed under it",
    `select public.sq_replace_stage_puzzle(${orderStageOne}, '${JSON.stringify(gridConfig)}'::jsonb, '${JSON.stringify(grid)}'::jsonb)`,
    "STAGE_IN_PLAY"
  );
  await db.query(`update public.game_rooms set status = 'completed' where id = $1`, [orderRoom]);
  await db.query(`update public.game_sessions set status = 'completed' where id = $1`, [orderSession]);

  // ---- A password reset signs the user out everywhere (20261212150000) ----
  await resetRole(db);
  const someone = (await db.query("insert into auth.users (email) values ('signed-in@example.test') returning id")).rows[0].id;
  const bystander = (await db.query("insert into auth.users (email) values ('bystander@example.test') returning id")).rows[0].id;
  await db.query(
    `insert into auth.sessions (user_id) values ($1), ($1), ($2)`,
    [someone, bystander]
  );
  await db.query(
    `insert into auth.refresh_tokens (user_id) values ($1::text), ($1::text), ($2::text)`,
    [someone, bystander]
  );
  await expectRejected(db, "a signed-in user cannot sign someone else out", `set role authenticated; select public.sq_revoke_user_sessions('${someone}')`, "permission denied");
  await resetRole(db);
  await expectRejected(db, "an anonymous caller cannot sign anyone out", `set role anon; select public.sq_revoke_user_sessions('${someone}')`, "permission denied");
  await resetRole(db);
  await db.exec("set role service_role");
  const revokedSessions = await db.query("select public.sq_revoke_user_sessions($1) as n", [someone]);
  await resetRole(db);
  check("the reset ends both of the user's sessions", Number(revokedSessions.rows[0].n) === 2);
  check(
    "the user has no session or refresh token left",
    (await count(db, `select count(*) from auth.sessions where user_id = '${someone}'`)) === 0 &&
      (await count(db, `select count(*) from auth.refresh_tokens where user_id = '${someone}'`)) === 0
  );
  check(
    "other users stay signed in",
    (await count(db, `select count(*) from auth.sessions where user_id = '${bystander}'`)) === 1 &&
      (await count(db, `select count(*) from auth.refresh_tokens where user_id = '${bystander}'`)) === 1
  );

  // ---- Score totals summed in the database (20261213120000) ----
  await resetRole(db);
  const scored = (
    await db.query("select session_id from public.score_ledger group by session_id order by count(*) desc limit 1")
  ).rows[0]?.session_id;
  check("a session with score entries exists to check the totals against", scored != null);
  await expectRejected(db, "a signed-in user cannot read a session's score totals directly", `set role authenticated; select public.sq_session_score_totals(${Number(scored)})`, "permission denied");
  await resetRole(db);
  await expectRejected(db, "an anonymous caller cannot read a session's score totals directly", `set role anon; select public.sq_session_score_totals(${Number(scored)})`, "permission denied");
  await resetRole(db);
  await db.exec("set role service_role");
  const totals = (await db.query("select public.sq_session_score_totals($1) as totals", [scored])).rows[0].totals;
  await resetRole(db);
  const ledgerSums = (
    await db.query(
      `select coalesce(sum(points_delta), 0)::bigint as points, count(*)::bigint as events,
              count(distinct (player_id, team_id, stage_id, event_type))::bigint as groups
         from public.score_ledger where session_id = $1`,
      [scored]
    )
  ).rows[0];
  const parsed = (typeof totals === "string" ? JSON.parse(totals) : totals).totals;
  check(
    "score totals add up to the ledger: same points, same events, one row per player, team, stage and event",
    Array.isArray(parsed) &&
      parsed.reduce((sum, row) => sum + Number(row.points), 0) === Number(ledgerSums.points) &&
      parsed.reduce((sum, row) => sum + Number(row.events), 0) === Number(ledgerSums.events) &&
      parsed.length === Number(ledgerSums.groups),
    JSON.stringify({ parsed: parsed?.length, ledgerSums })
  );
  await db.exec("set role service_role");
  const none = (await db.query("select public.sq_session_score_totals(-1) as totals")).rows[0].totals;
  const feedTeam = (
    await db.query(`select team_id from public.score_ledger where session_id = $1 and team_id is not null limit 1`, [scored])
  ).rows[0]?.team_id;
  const withFeed = (await db.query("select public.sq_session_score_totals($1, $2) as result", [scored, feedTeam])).rows[0].result;
  await resetRole(db);
  check(
    "a session without score entries has empty totals and no feed",
    (() => {
      const empty = typeof none === "string" ? JSON.parse(none) : none;
      return Array.isArray(empty.totals) && empty.totals.length === 0 && Array.isArray(empty.ledger) && empty.ledger.length === 0;
    })()
  );
  const expectedFeed = (
    await db.query(
      `select id from public.score_ledger where session_id = $1 and (team_id = $2 or event_type = 'stage_completion') order by id`,
      [scored, feedTeam]
    )
  ).rows.map(row => Number(row.id));
  const feed = (typeof withFeed === "string" ? JSON.parse(withFeed) : withFeed).ledger;
  check(
    "a team's feed is its own rows and every chapter completion, in order, without metadata",
    JSON.stringify(feed.map(row => Number(row.id))) === JSON.stringify(expectedFeed) && feed.every(row => !("metadata" in row)),
    JSON.stringify({ feed: feed.length, expected: expectedFeed.length })
  );

  // --- supervisor requests -------------------------------------------------
  const signups = await db.query(`
    insert into auth.users (email, raw_user_meta_data) values
      ('wants-host@example.test', '{"full_name":"Wants Host","requested_role":"game_host"}'),
      ('just-plays@example.test', '{"full_name":"Just Plays"}'),
      ('wants-admin@example.test', '{"full_name":"Sneaky","requested_role":"super_admin"}')
    returning id, email
  `);
  const wantsHost = signups.rows.find((row) => row.email === "wants-host@example.test").id;
  check(
    "a signup that asks for supervisor creates one pending request",
    (await count(db, `select count(*) from public.role_requests where user_id = '${wantsHost}' and status = 'pending' and requested_role = 'game_host'`)) === 1
  );
  check(
    "the signup still starts as a player",
    (await count(db, `select count(*) from public.profiles where id = '${wantsHost}' and role = 'player'`)) === 1
  );
  check(
    "signups without the flag, or asking for another role, create no request",
    (await count(db, `select count(*) from public.role_requests r join auth.users u on u.id = r.user_id where u.email in ('just-plays@example.test', 'wants-admin@example.test')`)) === 0
  );
  await expectRejected(
    db,
    "only one pending request per user",
    `insert into public.role_requests (user_id) values ('${wantsHost}')`,
    "duplicate key"
  );
  await expectRejected(
    db,
    "a request cannot ask for super_admin",
    `insert into public.role_requests (user_id, requested_role) values ('${playerId}', 'super_admin')`,
    "check constraint"
  );
  await expectRejected(
    db,
    "an approved request must name the granted role",
    `update public.role_requests set status = 'approved', decided_at = now() where user_id = '${wantsHost}'`,
    "check constraint"
  );
  const ownRequests = await asUser(db, wantsHost, "select count(*) from public.role_requests").catch(() => null);
  await resetRole(db);
  check("a signed-in user cannot read role requests directly", ownRequests === null);
  const anonRequests = await asAnon(db, "select count(*) from public.role_requests").catch(() => null);
  await resetRole(db);
  check("anon cannot read role requests", anonRequests === null);
  await expectRejected(
    db,
    "a signed-in user cannot insert a role request directly",
    `set role authenticated; insert into public.role_requests (user_id) values ('${playerId}')`,
    "permission denied"
  );
  await resetRole(db);
  await db.exec("set role service_role");
  await db.query(
    `update public.role_requests set status = 'approved', granted_role = 'game_host', decided_by = $2, decided_at = now() where user_id = $1 and status = 'pending'`,
    [wantsHost, adminId]
  );
  await resetRole(db);
  check(
    "service_role decides a request",
    (await count(db, `select count(*) from public.role_requests where user_id = '${wantsHost}' and status = 'approved'`)) === 1
  );

  // ---- No game function is callable from the browser (20261214120000) ----
  await resetRole(db);
  const fnAcl = (
    await db.query(
      `select p.oid::regprocedure::text as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authed,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname like 'sq\\_%'
        order by 1`
    )
  ).rows;
  check("the game functions exist to check", fnAcl.length >= 15, String(fnAcl.length));
  const exposed = fnAcl.filter(row => row.anon || row.authed).map(row => row.fn);
  check("no sq_* function is executable by anon or authenticated (no direct /rest/v1/rpc)", exposed.length === 0, exposed.join(", "));
  const unreachable = fnAcl.filter(row => !row.service).map(row => row.fn);
  check("the Worker's service_role can still execute every sq_* function", unreachable.length === 0, unreachable.join(", "));
  await expectRejected(db, "the anon key cannot lock a team directly", "set role anon; select public.sq_set_team_locked(1, true)", "permission denied");
  await resetRole(db);
  // Row-level security helpers must stay callable, or signed-in reads break.
  const helpers = (
    await db.query(
      `select bool_and(has_function_privilege('authenticated', p.oid, 'execute')) as ok
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('is_content_admin', 'is_super_admin', 'can_read_room')`
    )
  ).rows[0].ok;
  check("the RLS helper functions stay executable by signed-in users", helpers === true);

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
