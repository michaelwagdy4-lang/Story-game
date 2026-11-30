# Supabase target backend

**Status: live and consumed by the new backend.** The Cloudflare Worker in
`worker/` reads and writes this database with the service role and calls the
`sq_*` functions for every authoritative game action. Auth is Supabase Auth and
uploads go to the buckets below. The legacy Express/tRPC runtime still uses
MySQL through Drizzle and Manus for auth/storage; it stays in place until the
migration is accepted (see [../docs/ARCHITECTURE_MIGRATION.md](../docs/ARCHITECTURE_MIGRATION.md)).

## What is here

| File | Contents |
| --- | --- |
| `migrations/20261130120000_storyquest_core_schema.sql` | 15 tables, enums, indexes, foreign keys, check constraints |
| `migrations/20261130120100_storyquest_functions_triggers.sql` | `updated_at` triggers, profile provisioning from `auth.users`, role helpers, role-escalation guard, publication guard |
| `migrations/20261130120200_storyquest_rls.sql` | Row Level Security on every table, least-privilege grants |
| `migrations/20261130120300_storyquest_storage_realtime.sql` | Four storage buckets with policies, realtime publication and replica identity |
| `migrations/20261130130000_storyquest_atomic_gameplay.sql` | `sq_*` atomic gameplay functions: join, draw, place, resolve, submit answer, activate, plus the `sq_public_card` projection |

Verification: `pnpm db:verify` applies all four files to an in-process PostgreSQL
(PGlite) and asserts 25 behaviours — table presence, RLS on every table, profile
provisioning, publishing guards, anon/player read isolation, role and score
tamper rejection, room membership isolation, and avatar folder ownership.

## Security model

- The trusted Node API talks to Postgres with `service_role`, which bypasses RLS.
  **All writes** to rooms, sessions, claims, progress and the score ledger happen
  there.
- Browser clients are read-only. Guests are anonymous and go through the API;
  signed-in players additionally get realtime reads for their own room.
- `cards` (which hold answers) are readable only by content admins and the
  service role. There is no anon/authenticated grant on the table.
- `profiles` can be renamed by their owner, but `role` is not granted to clients
  and a trigger rejects role changes from non-super-admins.
- `room_players.individual_score` is not granted for update — only `status` and
  `last_seen_at`, so a player cannot rewrite a score even by direct API call.

## Identity mapping

| MySQL runtime | Supabase target |
| --- | --- |
| `users.openId` (Manus) | `auth.users.id` (uuid) with `profiles` 1:1 |
| `users.role` enum | `profiles.role` (`user_role` enum) |
| `users.id` int FKs | `profiles.id` uuid FKs |
| Guest player: `roomPlayers.guestSessionHash` | unchanged (`room_players.guest_session_hash`) |
| camelCase column names | snake_case (`grid_rows`/`grid_columns` replace `rows`/`columns`, reserved-ish in SQL style) |

## Storage buckets

| Bucket | Public read | Write |
| --- | --- | --- |
| `story-artwork` | yes | content admins |
| `card-images` | yes | content admins |
| `puzzle-images` | yes | content admins |
| `avatars` | yes | owner folder only (`<uid>/…`) |

Uploads are limited to 10 MB (2 MB for avatars) and to JPEG/PNG/WebP/GIF.

## Realtime

`game_rooms`, `room_players`, `room_teams`, `game_sessions`,
`team_stage_progress`, `card_claims`, `score_ledger` and
`team_puzzle_discoveries` are added to the `supabase_realtime` publication with
`replica identity full`. Players subscribe with the anon/authenticated key; RLS
limits each subscriber to their own room. Replacing today's 2.5 s polling is the
first realtime deliverable once the runtime is ported.

## Applying to a real project

```bash
supabase link --project-ref <ref>
supabase db push          # applies migrations/*.sql in order
```

Or paste each file into the dashboard SQL editor in filename order. The files are
plain PostgreSQL; only `auth.*`, `storage.*` and `supabase_realtime` are
Supabase-provided objects.

Then create the first administrator:

```sql
update public.profiles set role = 'super_admin' where email = 'owner@example.com';
```

## Cutover status

| Step | Status |
| --- | --- |
| 1. Postgres data layer | COMPLETED — replaced by PostgREST/RPC access in `worker/repo.ts`; Drizzle is no longer on the request path |
| 2. Point the runtime at Postgres | COMPLETED — the Worker talks to this project only |
| 3. Supabase Auth instead of Manus OAuth | COMPLETED — `worker/auth.ts` validates the JWT, `profiles` provisioning is trigger-based |
| 4. Supabase Storage instead of Manus presign | COMPLETED — Worker uploads to `story-artwork` with the service role |
| 5. Realtime | PARTIAL — publication is live (8 tables); the room authority is the `RoomCoordinator` Durable Object, and the SPA still polls `game.state` |
| 6. Data migration from MySQL | NOT IMPLEMENTED — only needed if existing rows must be preserved, then retire the Manus credentials |

Verification: `pnpm db:verify` (47 checks) plus the live-database execution
recorded in [../PROJECT_SETUP_REPORT.md](../PROJECT_SETUP_REPORT.md).
