// Regression tests for the Nahumia content seed and the category gameplay it
// depends on. Every test runs the project's real migrations against a local
// PostgreSQL (PGlite), then either applies the seed or drives the real
// `sq_*` gameplay functions. Nothing here touches the live Supabase project.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
// The local harness is plain ESM with no published types; vitest runs it as-is.
import { startLocalSupabase } from "./lib/local-supabase.mjs";

const root = process.cwd();
const seedPath = path.join(root, "supabase", "seed", "20261202_nahumia_cards_seed.sql");
const bundlePath = path.join(root, "content", "nahumia.story.json");

const CATEGORY_CODES: Record<string, string> = {
  prayer: "PRAYER",
  situation: "SITUATION",
  response: "RESPONSE",
  PRESENT: "PRESENT",
};

type BundleCard = {
  id: string;
  stage_number: number;
  stage_name: string;
  stage_chapters: string;
  category: string;
  category_name: string;
  order_in_stage: number;
  text: string;
};

async function loadFixture() {
  const [seed, bundleRaw] = await Promise.all([readFile(seedPath, "utf8"), readFile(bundlePath, "utf8")]);
  return { seed, bundle: JSON.parse(bundleRaw) as { cards: BundleCard[] } };
}

async function boot(users: Record<string, { role?: string; password?: string; displayName?: string }>) {
  return startLocalSupabase({ root, users });
}

async function apply(harness: Awaited<ReturnType<typeof boot>>, sql: string) {
  await harness.db.exec(sql);
}

async function counts(harness: Awaited<ReturnType<typeof boot>>) {
  const { rows } = await harness.db.query(`
    select
      (select count(*) from public.stories where slug = 'nahumia')::int as stories,
      (select count(*) from public.story_stages s join public.stories t on t.id = s.story_id where t.slug = 'nahumia')::int as stages,
      (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.source_key is not null)::int as cards,
      (select count(*) from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia')::int as limits,
      (select count(*) from public.stage_puzzle_configs p join public.story_stages s on s.id = p.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia')::int as puzzles,
      (select count(*) from public.puzzle_pieces p join public.story_stages s on s.id = p.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia')::int as pieces,
      (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.category_id is null)::int as cards_without_category,
      (select count(*) from public.stories where slug = 'nahumia' and status <> 'draft')::int as not_draft
  `);
  const row = rows[0] as Record<string, number>;
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

const EXPECTED_COUNTS = {
  stories: 1,
  stages: 6,
  cards: 240,
  limits: 24,
  puzzles: 6,
  pieces: 54,
  cards_without_category: 0,
  not_draft: 0,
};

describe("Nahumia seed", () => {
  it(
    "seeds exactly the bundle, is idempotent, upgrades legacy rows and preserves custom content",
    { timeout: 180000 },
    async () => {
      const { seed, bundle } = await loadFixture();
      const harness = await boot({
        "admin@example.test": { role: "super_admin", displayName: "Seed Admin" },
      });
      try {
        await apply(harness, seed);
        const first = await counts(harness);
        expect(first).toEqual(EXPECTED_COUNTS);

        // ---- The database matches content/nahumia.story.json exactly ------
        const { rows: cardRows } = await harness.db.query(`
          select c.source_key, c.title, c.body, c.active, c.is_distractor,
                 c.stage_id, s.stage_number, cat.code as category_code
          from public.cards c
          join public.stories t on t.id = c.story_id and t.slug = 'nahumia'
          join public.story_stages s on s.id = c.stage_id
          join public.card_categories cat on cat.id = c.category_id
          where c.source_key is not null
          order by c.source_key
        `);
        const bySourceKey = new Map((cardRows as any[]).map(row => [row.source_key, row]));
        expect(bySourceKey.size).toBe(240);
        for (const card of bundle.cards) {
          const row = bySourceKey.get(card.id);
          expect(row, `missing card ${card.id}`).toBeTruthy();
          expect(row.stage_number).toBe(card.stage_number);
          expect(row.category_code).toBe(CATEGORY_CODES[card.category]);
          // The player-facing title is the real card text, not "صلاة · 1".
          expect(row.title).toBe(card.text);
          expect(row.body).toBe(card.text);
          expect(row.active).toBe(true);
          expect(row.is_distractor).toBe(false);
        }

        // 10 available cards per category per stage, 5 required / 5 maximum.
        const { rows: distribution } = await harness.db.query(`
          select s.stage_number, cat.code, count(*)::int as cards,
                 l.required_count, l.max_count, s.completion_mode
          from public.cards c
          join public.story_stages s on s.id = c.stage_id
          join public.stories t on t.id = c.story_id and t.slug = 'nahumia'
          join public.card_categories cat on cat.id = c.category_id
          join public.stage_category_limits l on l.stage_id = s.id and l.category_id = c.category_id
          where c.source_key is not null
          group by s.stage_number, cat.code, l.required_count, l.max_count, s.completion_mode
          order by 1, 2
        `);
        expect(distribution).toHaveLength(24);
        for (const row of distribution as any[]) {
          expect(row.cards).toBe(10);
          expect(row.required_count).toBe(5);
          expect(row.max_count).toBe(5);
          expect(row.completion_mode).toBe("exact");
        }

        // ---- Every prerequisite object is in the merged migration chain ----
        const { rows: objects } = await harness.db.query(`
          select
            (select count(*)::int from information_schema.tables
              where table_schema = 'public' and table_name in (
                'profiles', 'stories', 'story_stages', 'cards', 'stage_puzzle_configs',
                'puzzle_pieces', 'game_rooms', 'room_teams', 'room_players', 'game_sessions',
                'team_stage_progress', 'card_claims', 'score_ledger', 'team_puzzle_discoveries',
                'card_categories', 'stage_category_limits', 'game_stage_category_progress',
                'accepted_stage_cards'
              )) as tables,
            (select count(*)::int from information_schema.columns
              where table_schema = 'public' and (table_name, column_name) in (
                ('cards', 'category_id'), ('cards', 'source_key'),
                ('cards', 'puzzle_piece_id'), ('story_stages', 'completion_mode')
              )) as columns,
            (select to_regprocedure('public.sq_place_card(bigint, bigint, text)') is null) as old_place_removed,
            (select to_regprocedure('public.sq_resolve_claim(bigint, bigint, text, boolean)') is null) as old_resolve_removed
        `);
        expect(objects[0]).toEqual({
          tables: 18,
          columns: 4,
          old_place_removed: true,
          old_resolve_removed: true,
        });

        // ---- Grants from the prerequisite migrations are effective ---------
        const { rows: grants } = await harness.db.query(`
          select
            has_table_privilege('service_role', 'public.cards', 'SELECT') as cards_select,
            has_table_privilege('service_role', 'public.stage_category_limits', 'SELECT') as limits_select,
            has_table_privilege('service_role', 'public.accepted_stage_cards', 'SELECT') as accepted_select,
            has_function_privilege('service_role', 'public.sq_resolve_claim(bigint, bigint, text, boolean, text)', 'EXECUTE') as resolve_execute,
            has_function_privilege('service_role', 'public.sq_submit_stage_card(bigint, bigint, bigint, text)', 'EXECUTE') as submit_execute,
            has_function_privilege('service_role', 'public.sq_stage_category_state(bigint)', 'EXECUTE') as state_execute
        `);
        expect(grants[0]).toEqual({
          cards_select: true,
          limits_select: true,
          accepted_select: true,
          resolve_execute: true,
          submit_execute: true,
          state_execute: true,
        });

        // ---- Custom content survives a re-run ------------------------------
        await harness.db.query(
          `insert into public.card_categories (code, name_ar, name_en, color, display_order)
           values ('CUSTOM', 'مخصص', 'Custom', '#123456', 99)`
        );
        const { rows: customCategory } = await harness.db.query(
          "select id from public.card_categories where code = 'CUSTOM'"
        );
        const customCategoryId = customCategory[0].id;
        const { rows: storyRows } = await harness.db.query(
          "select id from public.stories where slug = 'nahumia'"
        );
        const { rows: stageRows } = await harness.db.query(
          "select id from public.story_stages where story_id = $1 and stage_number = 1",
          [storyRows[0].id]
        );
        // Hand-created cards have no source_key and must survive the seed.
        const customCard = await harness.db.query(
          `insert into public.cards (story_id, stage_id, category_id, title, body)
           values ($1, $2, $3, 'كارت مخصص', 'محتوى مخصص')
           returning id`,
          [storyRows[0].id, stageRows[0].id, customCategoryId]
        );
        const customCardId = customCard.rows[0].id;
        await harness.db.query(
          `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
           values ($1, $2, 1, 2)`,
          [stageRows[0].id, customCategoryId]
        );

        // Simulate a card written by the previous generic-title seed.
        const { rows: adoptedBefore } = await harness.db.query(
          "select id from public.cards where source_key = 'S1-prayer-01'"
        );
        await harness.db.query(
          `update public.cards
             set source_key = null, title = 'صلاة · 1', body = 'محتوى قديم'
           where id = $1`,
          [adoptedBefore[0].id]
        );

        await apply(harness, seed);
        const second = await counts(harness);
        expect(second).toEqual({ ...EXPECTED_COUNTS, limits: 25 });

        const { rows: adoptedAfter } = await harness.db.query(
          "select id, title, body, source_key from public.cards where id = $1",
          [adoptedBefore[0].id]
        );
        expect(adoptedAfter[0].source_key).toBe("S1-prayer-01");
        expect(adoptedAfter[0].title).toBe("مز 137: 1، البكاء على صهيون");
        expect(adoptedAfter[0].body).toBe("مز 137: 1، البكاء على صهيون");
        // The upgrade reused the row instead of inserting a duplicate.
        expect(Number(adoptedAfter[0].id)).toBe(Number(adoptedBefore[0].id));

        const { rows: customAfter } = await harness.db.query(
          `select c.title, c.category_id, cat.code
             from public.cards c join public.card_categories cat on cat.id = c.category_id
            where c.id = $1`,
          [customCardId]
        );
        expect(customAfter[0]).toEqual({
          title: "كارت مخصص",
          category_id: customCategoryId,
          code: "CUSTOM",
        });
        const { rows: customLimit } = await harness.db.query(
          "select required_count, max_count from public.stage_category_limits where stage_id = $1 and category_id = $2",
          [stageRows[0].id, customCategoryId]
        );
        expect(customLimit[0]).toEqual({ required_count: 1, max_count: 2 });

        // A third run is still a no-op.
        await apply(harness, seed);
        expect(await counts(harness)).toEqual({ ...EXPECTED_COUNTS, limits: 25 });
      } finally {
        await harness.close();
      }
    }
  );

  it(
    "never assigns the story to an arbitrary profile and requires an authorised owner",
    { timeout: 180000 },
    async () => {
      const { seed } = await loadFixture();
      const harness = await boot({
        "player-one@example.test": { role: "player", displayName: "Player One" },
        "player-two@example.test": { role: "player", displayName: "Player Two" },
      });
      try {
        const [{ rows: profiles }] = await Promise.all([
          harness.db.query("select id, role from public.profiles order by id"),
        ]);
        const [first, second] = profiles as Array<{ id: string; role: string }>;

        // No administrator at all: refuse, do not fall back to a player profile.
        await expect(apply(harness, seed)).rejects.toThrow(/no content administrator profile exists/);
        await harness.db.exec("rollback");
        const { rows: noStory } = await harness.db.query("select count(*)::int as count from public.stories");
        expect(noStory[0].count).toBe(0);

        // Two administrators: the seed demands an explicit, deterministic owner.
        await harness.db.query("update public.profiles set role = 'content_admin'");
        await expect(apply(harness, seed)).rejects.toThrow(/choose the authorised story owner explicitly/);
        await harness.db.exec("rollback");

        // A configured profile that is not an administrator is refused.
        await harness.db.query("update public.profiles set role = 'player' where id = $1", [second.id]);
        await harness.db.query("select set_config('storyquest.seed_owner_id', $1, false)", [second.id]);
        await expect(apply(harness, seed)).rejects.toThrow(/is not a content administrator/);
        await harness.db.exec("rollback");

        // The authorised administrator is used and recorded as the owner.
        await harness.db.query("select set_config('storyquest.seed_owner_id', $1, false)", [first.id]);
        await apply(harness, seed);
        const { rows: story } = await harness.db.query(
          "select created_by, status from public.stories where slug = 'nahumia'"
        );
        expect(story[0].created_by).toBe(first.id);
        expect(story[0].status).toBe("draft");
      } finally {
        await harness.close();
      }
    }
  );
});

describe("Nahumia category gameplay", () => {
  it(
    "accepts 5 of 10 cards per category, rejects a sixth, and completes the stage after 20 cards",
    { timeout: 180000 },
    async () => {
      const { seed } = await loadFixture();
      const harness = await boot({
        "host@example.test": { role: "super_admin", displayName: "Host" },
      });
      try {
        await apply(harness, seed);
        const { rows: storyRows } = await harness.db.query(
          "select id from public.stories where slug = 'nahumia'"
        );
        const storyId = storyRows[0].id;
        const { rows: hostRows } = await harness.db.query(
          "select id from public.profiles where email = 'host@example.test'"
        );
        const hostId = hostRows[0].id;
        const { rows: stages } = await harness.db.query(
          "select id, stage_number from public.story_stages where story_id = $1 order by stage_number",
          [storyId]
        );
        const stageOne = stages[0];
        const stageTwo = stages[1];

        const room = await harness.db.query(
          `insert into public.game_rooms
             (code, name, story_id, host_id, status, max_players, team_count, players_per_team)
           values ('NAHSEED1', 'Nahumia seed room', $1, $2, 'active', 8, 2, 4)
           returning id`,
          [storyId, hostId]
        );
        const roomId = room.rows[0].id;
        const team = await harness.db.query(
          `insert into public.room_teams (room_id, name, color, max_players, status)
           values ($1, 'Team One', 'teal', 4, 'playing')
           returning id`,
          [roomId]
        );
        const teamId = team.rows[0].id;
        const player = await harness.db.query(
          `insert into public.room_players (room_id, team_id, display_name, guest_session_hash, status)
           values ($1, $2, 'Player One', 'guest-hash-one', 'playing')
           returning id`,
          [roomId, teamId]
        );
        const playerId = player.rows[0].id;
        const session = await harness.db.query(
          `insert into public.game_sessions (room_id, status) values ($1, 'active') returning id`,
          [roomId]
        );
        const sessionId = session.rows[0].id;
        await harness.db.query(
          `insert into public.team_stage_progress
             (session_id, team_id, stage_id, revealed_pieces, total_pieces, status)
           values ($1, $2, $3, 0, 9, 'playing'), ($1, $2, $4, 0, 9, 'waiting')`,
          [sessionId, teamId, stageOne.id, stageTwo.id]
        );

        const { rows: cards } = await harness.db.query(
          `select c.id, c.source_key, cat.code as category_code
             from public.cards c
             join public.card_categories cat on cat.id = c.category_id
            where c.story_id = $1 and c.stage_id = $2 and c.source_key is not null
            order by c.source_key`,
          [storyId, stageOne.id]
        );
        expect(cards).toHaveLength(40);

        const submit = async (cardId: number) => {
          const claim = await harness.db.query(
            `insert into public.card_claims (session_id, card_id, team_id, player_id, status)
             values ($1, $2, $3, $4, 'claimed')
             returning id`,
            [sessionId, cardId, teamId, playerId]
          );
          const result = await harness.db.query(
            "select public.sq_submit_stage_card($1, $2, $3) as result",
            [roomId, playerId, cardId]
          );
          return { claimId: claim.rows[0].id, result: result.rows[0].result as any };
        };

        const accepted: any[] = [];
        for (const code of ["PRAYER", "SITUATION", "RESPONSE", "PRESENT"]) {
          const categoryCards = (cards as any[]).filter(card => card.category_code === code);
          // Ten cards are available; only five may be accepted.
          expect(categoryCards).toHaveLength(10);
          for (const card of categoryCards.slice(0, 5)) {
            const { result } = await submit(card.id);
            expect({ code, accepted: result.accepted, rejected: result.rejected ?? null }).toEqual({
              code,
              accepted: true,
              rejected: null,
            });
            accepted.push(result);
          }
          if (code === "PRAYER") {
            const sixth = await submit(categoryCards[5].id);
            expect(sixth.result.accepted).toBe(false);
            expect(sixth.result.rejected).toBe("CATEGORY_FULL");
            expect(sixth.result.acceptedCount).toBe(5);
            expect(sixth.result.requiredCount).toBe(5);
            expect(sixth.result.maxCount).toBe(5);
            const { rows: returned } = await harness.db.query(
              "select status from public.card_claims where id = $1",
              [sixth.claimId]
            );
            expect(returned[0].status).toBe("returned");
          }
        }

        // Cards 10-20 arrive after the 9-piece puzzle is already complete; they
        // must still be accepted and scored instead of raising PUZZLE_COMPLETE.
        expect(accepted).toHaveLength(20);
        expect(accepted[9].accepted).toBe(true);
        expect(accepted[9].puzzlePiece ?? null).toBeNull();
        expect(accepted[19].completed).toBe(true);
        expect(accepted[19].revealedPieces).toBe(9);
        expect(accepted[19].storyCompleted).toBe(false);

        const { rows: progress } = await harness.db.query(
          "select stage_id, status, revealed_pieces, total_pieces, correct_cards from public.team_stage_progress where session_id = $1 order by stage_id",
          [sessionId]
        );
        expect(progress[0]).toMatchObject({
          stage_id: stageOne.id,
          status: "completed",
          revealed_pieces: 9,
          total_pieces: 9,
        });
        expect(progress[1]).toMatchObject({ stage_id: stageTwo.id, status: "playing" });

        const { rows: categoryProgress } = await harness.db.query(
          `select cat.code, p.accepted_count
             from public.game_stage_category_progress p
             join public.card_categories cat on cat.id = p.category_id
            where p.team_id = $1 and p.stage_id = $2
            order by cat.code`,
          [teamId, stageOne.id]
        );
        expect(categoryProgress).toHaveLength(4);
        for (const row of categoryProgress as any[]) {
          expect(row.accepted_count).toBe(5);
        }

        const { rows: acceptedCount } = await harness.db.query(
          "select count(*)::int as count from public.accepted_stage_cards where team_id = $1",
          [teamId]
        );
        expect(acceptedCount[0].count).toBe(20);
        const { rows: discoveries } = await harness.db.query(
          "select count(*)::int as count from public.team_puzzle_discoveries where team_id = $1",
          [teamId]
        );
        expect(discoveries[0].count).toBe(9);

        const { rows: state } = await harness.db.query(
          "select public.sq_stage_category_state($1) as state",
          [stageOne.id]
        );
        const categoryState = state[0].state as any[];
        expect(categoryState).toHaveLength(4);
        for (const category of categoryState) {
          expect(category.requiredCount).toBe(5);
          expect(category.maxCount).toBe(5);
          expect(category.availableCards).toBe(10);
        }
      } finally {
        await harness.close();
      }
    }
  );
});
