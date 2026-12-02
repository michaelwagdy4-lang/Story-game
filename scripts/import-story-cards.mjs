#!/usr/bin/env node
// Imports a story/card bundle (the JSON shape produced for "نحميا": stages plus
// 240 cards across the four card categories) into the app's own database.
//
//   node scripts/import-story-cards.mjs                     # dry run: validate + plan
//   node scripts/import-story-cards.mjs --apply             # write to Supabase
//   node scripts/import-story-cards.mjs --apply --url http://127.0.0.1:3210/local-supabase --key local
//
// The write goes through the same PostgREST surface the app uses, so it works
// against a real Supabase project and against the local stack
// (`scripts/local-browser-stack.mjs`) without any database password. Only
// additive, idempotent operations are performed: re-running it updates the rows
// it created before instead of duplicating them, and it never deletes content.
//
// Mapping of the bundle onto the schema (schema is unchanged, no migrations):
//   stage_name       -> story_stages.title
//   stage_chapters   -> story_stages.subtitle
//   text             -> cards.title and cards.body (the real card content is the
//                       player-facing title, not a generic "صلاة · 3" label)
//   id               -> cards.source_key (stable import identity)
//   category         -> cards.category_id (card_categories.code)
//   stage limits     -> stage_category_limits (required = max = cards per category)
//   puzzle           -> a 3x3 config + pieces, only when the stage has none
//
// Identity for idempotency: story by slug, stage by (story_id, stage_number),
// card by (story_id, source_key), with the old generic title as a fallback for
// rows created before source_key existed. Cards are created as `draft` content
// (story status draft) so nothing reaches players until a host publishes it.

import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

function flag(name) {
  return process.argv.includes(`--${name}`);
}
function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
}

const APPLY = flag("apply");
const FILE = path.resolve(root, option("file", "content/nahumia.story.json"));
const SLUG = option("slug", "nahumia");
const STORY_TITLE = option("title", "نحميا — الحزن والبكاء حتى التجديد والفرح");
const OWNER_EMAIL = option("owner-email", null);
const BASE_URL = (option("url", process.env.SUPABASE_URL ?? "") || "").replace(/\?.*$/, "").replace(/\/$/, "");
const API_KEY = option("key", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");

const CATEGORY_CODES = { prayer: "PRAYER", situation: "SITUATION", response: "RESPONSE", PRESENT: "PRESENT" };
const REQUIRED_FIELDS = [
  "id",
  "stage_number",
  "stage_name",
  "stage_chapters",
  "category",
  "category_name",
  "order_in_stage",
  "text",
];

class ImportError extends Error {}

function fail(message) {
  throw new ImportError(message);
}

function log(message) {
  console.log(`[content] ${message}`);
}

// ---------------------------------------------------------------------------
// Bundle loading and validation — everything is checked before a single write.
// ---------------------------------------------------------------------------
async function loadBundle() {
  let raw;
  try {
    raw = await readFile(FILE, "utf8");
  } catch {
    fail(`could not read ${path.relative(root, FILE)} — pass --file <path>`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`bundle is not valid JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed?.cards) || parsed.cards.length === 0) {
    fail("bundle must contain a non-empty `cards` array");
  }

  const seenIds = new Set();
  const stages = new Map();
  for (const [index, card] of parsed.cards.entries()) {
    const where = `cards[${index}]`;
    for (const field of REQUIRED_FIELDS) {
      if (card[field] === undefined || card[field] === null || card[field] === "") {
        fail(`${where} is missing required field \`${field}\``);
      }
    }
    if (typeof card.text !== "string" || card.text.trim() === "") fail(`${where}.text is empty`);
    if (card.text.length > 220) fail(`${where}.text is longer than 220 characters`);
    if (!CATEGORY_CODES[card.category]) fail(`${where}.category "${card.category}" is not one of ${Object.keys(CATEGORY_CODES).join(", ")}`);
    if (!Number.isInteger(card.stage_number) || card.stage_number < 1) fail(`${where}.stage_number must be a positive integer`);
    if (!Number.isInteger(card.order_in_stage) || card.order_in_stage < 1) fail(`${where}.order_in_stage must be a positive integer`);
    if (seenIds.has(card.id)) fail(`duplicate card id "${card.id}"`);
    seenIds.add(card.id);

    const stage = stages.get(card.stage_number) ?? {
      stageNumber: card.stage_number,
      title: card.stage_name,
      subtitle: card.stage_chapters,
      cards: [],
    };
    if (stage.title !== card.stage_name) fail(`stage ${card.stage_number} has two different names ("${stage.title}" / "${card.stage_name}")`);
    if (stage.subtitle !== card.stage_chapters) fail(`stage ${card.stage_number} has two different chapter ranges`);
    stage.cards.push(card);
    stages.set(card.stage_number, stage);
  }

  const ordered = [...stages.values()].sort((a, b) => a.stageNumber - b.stageNumber);
  for (const [index, stage] of ordered.entries()) {
    if (stage.stageNumber !== index + 1) fail(`stage numbers must start at 1 and be consecutive; found ${stage.stageNumber} at position ${index + 1}`);
    const labels = new Set();
    for (const card of stage.cards) {
      const label = cardLabel(card);
      if (labels.has(label)) fail(`stage ${stage.stageNumber} has two cards labelled "${label}" (same category and order_in_stage)`);
      labels.add(label);
    }
  }
  return { cards: parsed.cards, stages: ordered };
}

function cardLabel(card) {
  return `${card.category_name} · ${card.order_in_stage}`;
}

// ---------------------------------------------------------------------------
// PostgREST client
// ---------------------------------------------------------------------------
function requireTarget() {
  if (!BASE_URL) fail("no target database: set SUPABASE_URL or pass --url");
  if (!API_KEY) fail("no API key: set SUPABASE_SERVICE_ROLE_KEY or pass --key");
}

async function request(table, { query = "", method = "GET", body, headers = {} } = {}) {
  const response = await fetch(`${BASE_URL}/rest/v1/${table}${query}`, {
    method,
    headers: {
      apikey: API_KEY,
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    fail(`${method} ${table}${query} failed (${response.status}): ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function selectAll(table, query) {
  const first = await request(table, { query });
  return Array.isArray(first) ? first : [];
}

async function insertRow(table, row) {
  const result = await request(table, {
    method: "POST",
    body: row,
    headers: { prefer: "return=representation" },
  });
  if (!Array.isArray(result) || result.length !== 1) fail(`insert into ${table} did not return the new row`);
  return result[0];
}

async function updateRow(table, id, patch) {
  const result = await request(table, {
    query: `?id=eq.${id}`,
    method: "PATCH",
    body: patch,
    headers: { prefer: "return=representation" },
  });
  return Array.isArray(result) ? result[0] : null;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
async function resolveOwner() {
  const query = OWNER_EMAIL
    ? `?select=id,email,role&email=eq.${encodeURIComponent(OWNER_EMAIL)}&limit=1`
    : "?select=id,email,role&order=id.asc&limit=50";
  // Filtering an enum column with PostgREST `in.(...)` needs a typed array in
  // the SQL stand-in, so pick the owner in JavaScript instead.
  const rows = await selectAll("profiles", query);
  const [owner] = OWNER_EMAIL ? rows : rows.filter(row => ["super_admin", "content_admin"].includes(row.role));
  if (!owner) {
    fail(
      OWNER_EMAIL
        ? `no profile for ${OWNER_EMAIL}`
        : "no content admin profile exists; pass --owner-email <an existing content admin>"
    );
  }
  return owner;
}

async function resolveCategories() {
  const rows = await selectAll("card_categories", "?select=id,code&order=id.asc");
  if (!rows.length) fail("card_categories is empty — apply the migrations first (supabase/migrations/*.sql)");
  const byCode = new Map(rows.map(row => [String(row.code).toUpperCase(), row.id]));
  const missing = [...new Set(Object.values(CATEGORY_CODES))].filter(code => !byCode.has(code));
  if (missing.length) fail(`card_categories is missing: ${missing.join(", ")}`);
  return byCode;
}

async function ensureStory(owner) {
  const existing = await selectAll("stories", `?select=id,slug,title,status&slug=eq.${encodeURIComponent(SLUG)}&limit=1`);
  if (existing.length) return { story: existing[0], created: false };
  if (!APPLY) return { story: { id: null, slug: SLUG, title: STORY_TITLE, status: "draft" }, created: true };
  const story = await insertRow("stories", {
    slug: SLUG,
    title: STORY_TITLE,
    subtitle: "رحلة نحميا في ست مراحل: من الحزن إلى الفرح",
    story_language: "ar",
    status: "draft",
    created_by: owner.id,
  });
  return { story, created: true };
}

async function ensureStage(storyId, stage) {
  if (storyId === null) return { id: null, updated: true };
  const existing = await selectAll(
    "story_stages",
    `?select=id,stage_number,title,subtitle&story_id=eq.${storyId}&stage_number=eq.${stage.stageNumber}&limit=1`
  );
  const desired = { title: stage.title, subtitle: stage.subtitle };
  if (existing.length) {
    const row = existing[0];
    if (row.title === desired.title && row.subtitle === desired.subtitle) return { id: row.id, updated: false };
    if (!APPLY) return { id: row.id, updated: true };
    await updateRow("story_stages", row.id, desired);
    return { id: row.id, updated: true };
  }
  if (!APPLY) return { id: null, updated: true };
  const row = await insertRow("story_stages", {
    story_id: storyId,
    stage_number: stage.stageNumber,
    ...desired,
  });
  return { id: row.id, updated: true };
}

async function ensureCard(storyId, stageId, card, categories) {
  if (stageId === null) return { id: null, created: true, changed: true };
  const title = card.text;
  const categoryId = categories.get(CATEGORY_CODES[card.category]);
  const desired = {
    story_id: storyId,
    stage_id: stageId,
    category_id: categoryId,
    source_key: card.id,
    title,
    body: card.text,
    detail: null,
    card_type: "information",
    difficulty: "medium",
    is_distractor: false,
    educational_explanation: null,
    biblical_reference: null,
    question: null,
    answer: null,
    active: true,
  };
  // Match the stable source key first; fall back to the generic title written
  // by the first version of this importer so those rows are upgraded in place.
  const bySourceKey = await selectAll(
    "cards",
    `?select=id,title,body,category_id,active,source_key&story_id=eq.${storyId}&source_key=eq.${encodeURIComponent(card.id)}&limit=1`
  );
  const existing = bySourceKey.length
    ? bySourceKey
    : await selectAll(
        "cards",
        `?select=id,title,body,category_id,active,source_key&story_id=eq.${storyId}&stage_id=eq.${stageId}&source_key=is.null&title=eq.${encodeURIComponent(cardLabel(card))}&limit=1`
      );
  if (existing.length) {
    const row = existing[0];
    const unchanged =
      row.title === title &&
      row.body === desired.body &&
      row.category_id === desired.category_id &&
      row.source_key === card.id &&
      row.active === true;
    if (unchanged) return { id: row.id, created: false, changed: false };
    if (!APPLY) return { id: row.id, created: false, changed: true };
    await updateRow("cards", row.id, {
      source_key: desired.source_key,
      title: desired.title,
      body: desired.body,
      category_id: desired.category_id,
      active: true,
    });
    return { id: row.id, created: false, changed: true };
  }
  if (!APPLY) return { id: null, created: true, changed: false };
  const row = await insertRow("cards", desired);
  return { id: row.id, created: true, changed: false };
}

async function ensureLimits(stageId, counts, categories) {
  if (stageId === null) return counts.size;
  const desired = [...counts.entries()].map(([code, count]) => ({
    stage_id: stageId,
    category_id: categories.get(code),
    required_count: count,
    max_count: count,
  }));
  const existing = await selectAll(
    "stage_category_limits",
    `?select=id,category_id,required_count,max_count&stage_id=eq.${stageId}`
  );
  const byCategory = new Map(existing.map(row => [row.category_id, row]));
  // `exact` completion: the stage is done when each category reaches its count.
  if (APPLY) await updateRow("story_stages", stageId, { completion_mode: "exact" });
  for (const limit of desired) {
    const row = byCategory.get(limit.category_id);
    if (row) {
      if (row.required_count === limit.required_count && row.max_count === limit.max_count) continue;
      if (APPLY) await updateRow("stage_category_limits", row.id, { required_count: limit.required_count, max_count: limit.max_count });
      continue;
    }
    if (APPLY) await insertRow("stage_category_limits", limit);
  }
  return desired.length;
}

async function ensurePuzzle(stageId) {
  if (stageId === null) return { created: true };
  const existing = await selectAll("stage_puzzle_configs", `?select=id,grid_rows,grid_columns&stage_id=eq.${stageId}&limit=1`);
  if (existing.length) return { created: false };
  if (!APPLY) return { created: true };
  await insertRow("stage_puzzle_configs", { stage_id: stageId, grid_rows: 3, grid_columns: 3, total_pieces: 9 });
  const pieces = [];
  for (let piece = 0; piece < 9; piece += 1) {
    pieces.push({
      stage_id: stageId,
      piece_index: piece,
      row_index: Math.floor(piece / 3),
      column_index: piece % 3,
      x_percent: (piece % 3) * 33.34,
      y_percent: Math.floor(piece / 3) * 33.34,
      width_percent: 33.34,
      height_percent: 33.34,
    });
  }
  for (const piece of pieces) await insertRow("puzzle_pieces", piece);
  return { created: true };
}

async function main() {
  const bundle = await loadBundle();
  log(`bundle ${path.relative(root, FILE)}: ${bundle.cards.length} cards in ${bundle.stages.length} stages`);
  log(`target ${APPLY ? "WRITE" : "DRY RUN (add --apply to write)"}`);

  requireTarget();
  const owner = await resolveOwner();
  const categories = await resolveCategories();
  const { story, created: storyCreated } = await ensureStory(owner);
  log(
    `story ${SLUG}: ${storyCreated ? (APPLY ? `created id ${story.id}` : "will be created") : `exists (id ${story.id}, ${story.status})`}`
  );

  let cardsCreated = 0;
  let cardsChanged = 0;
  for (const stage of bundle.stages) {
    const { id: stageId } = await ensureStage(story.id, stage);
    const counts = new Map();
    let created = 0;
    let changed = 0;
    for (const card of stage.cards) {
      const code = CATEGORY_CODES[card.category];
      counts.set(code, (counts.get(code) ?? 0) + 1);
      const result = await ensureCard(story.id, stageId, card, categories);
      if (result.created) created += 1;
      if (result.changed) changed += 1;
    }
    await ensureLimits(stageId, counts, categories);
    const puzzle = await ensurePuzzle(stageId);
    cardsCreated += created;
    cardsChanged += changed;
    log(
      `stage ${stage.stageNumber} "${stage.title}" (${stage.subtitle}): ` +
        `${stage.cards.length} cards (${created} new, ${changed} changed), ` +
        `limits ${[...counts.entries()].map(([code, count]) => `${code}=${count}`).join(" ")}, ` +
        `puzzle ${puzzle.created ? (APPLY ? "created 3x3" : "will be created (3x3)") : "kept"}`
    );
  }

  if (!APPLY) {
    log(`dry run complete: ${bundle.cards.length} cards (${cardsCreated} new, ${cardsChanged} changed) would be ensured, nothing written`);
    log("re-run with --apply to write the content");
    return;
  }
  log(`done: ${cardsCreated} cards created, ${cardsChanged} cards updated in story ${story.id}`);
  log(`imported cards are in draft content; publish the story from the Content Studio when artwork is ready`);
}

main().catch(error => {
  if (error instanceof ImportError) {
    console.error(`[content] error: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
