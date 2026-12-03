#!/usr/bin/env node
// Browser acceptance run for the shipped Nahumia content.
//
//   node scripts/nahumia-acceptance.mjs
//
// Starts scripts/local-browser-stack.mjs with STORYQUEST_SEED_NAHUMIA=1, which
// applies supabase/seed/20261202_nahumia_cards_seed.sql (the exact SQL intended
// for Supabase) to PGlite and publishes the story. Then, in a real browser:
//
//   * the Content Studio lists the story as 6 stages / 240 cards;
//   * every stage row shows 4 configured categories, 40 linked cards and four
//     5/5 limits;
//   * the card library shows 240 cards, 60 per category, with real card text as
//     the title instead of a generic "صلاة · n";
//   * a room created from the story enforces 5 accepted cards per category:
//     a sixth is rejected, the stage completes at 20 accepted cards, all 9
//     puzzle pieces are revealed and stage 2 becomes active.
//
// Only the Supabase HTTP surface is emulated; tRPC, the Worker, the room channel,
// PostgreSQL, the migrations and the sq_* gameplay functions are real.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = path.resolve(import.meta.dirname, "..");
const SUPABASE_PREFIX = "/local-supabase";
const HOST_EMAIL = "host@storyquest.test";
const HOST_PASSWORD = "storyquest-host-password";
const REJECTION_MESSAGE = "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.";
const HOST_DISPLAY_NAME = "Host Captain";
const GUEST_DISPLAY_NAME = "Guest Player";
const STAGE_ONE_TITLE = "الحزن والبكاء";
const STAGE_TWO_TITLE = "الصلاة السهمية أمام الملك";

const chromiumDeps = process.env.HOME ? path.join(process.env.HOME, "chromium-deps") : null;
if (chromiumDeps && (await import("node:fs")).existsSync(path.join(chromiumDeps, "lib"))) {
  process.env.LD_LIBRARY_PATH = [path.join(chromiumDeps, "lib"), process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":");
  const fontsConf = path.join(chromiumDeps, "etc", "fonts.conf");
  if (!process.env.FONTCONFIG_FILE && (await import("node:fs")).existsSync(fontsConf)) {
    process.env.FONTCONFIG_FILE = fontsConf;
  }
}

const log = message => console.log(`[nahumia] ${message}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failures = [];
const check = (condition, label, detail = "") => {
  if (condition) {
    log(`  ok   ${label}`);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
    log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
};

async function waitFor(task, { label = "condition", timeout = 30000, interval = 200 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await task();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const TOAST_RECORDER = () => {
  const key = "__storyquestNahumiaToasts";
  window[key] = window[key] ?? [];
  const collect = () => {
    document.querySelectorAll("[data-sonner-toast]").forEach(node => {
      const text = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (text && !window[key].includes(text)) window[key].push(text);
    });
  };
  const observer = new MutationObserver(collect);
  observer.observe(document, { childList: true, subtree: true, characterData: true });
  collect();
};

const readBoard = page =>
  page.evaluate(() => {
    const text = node => (node?.textContent || "").replace(/\s+/g, " ").trim() || null;
    const counters = [...document.querySelectorAll(".category-counter")].map(node => {
      const value = text(node.querySelector(".category-counter__value")) || "";
      const counts = /^(\d+)\s*\/\s*(\d+)/.exec(value);
      const ceiling = /الأقصى\s*(\d+)/.exec(value);
      const note = text(node.querySelector(".category-counter__note")) || "";
      return {
        name: text(node.querySelector(".card-category-badge")),
        accepted: counts ? Number(counts[1]) : null,
        required: counts ? Number(counts[2]) : null,
        max: ceiling ? Number(ceiling[1]) : null,
        note,
        full: node.dataset.full === "true",
      };
    });
    const claim = document.querySelector(".claimed-card");
    const drawButton = document.querySelector(".deck-card button");
    const stats = [...document.querySelectorAll(".game-stats > div")].map(node => text(node));
    const puzzle = stats.find(item => item?.includes("تقدم المرحلة")) ?? "";
    const puzzleMatch = /(\d+)\s*\/\s*(\d+)/.exec(puzzle);
    return {
      heading: text(document.querySelector(".game-main-card h1")),
      stageLabel: text(document.querySelector(".game-heading .studio-kicker")),
      canDraw: Boolean(drawButton && !drawButton.disabled),
      deckCount: Number(text(document.querySelector(".deck-card strong")) ?? 0),
      claim: claim
        ? {
            title: text(claim.querySelector("h2")),
            category: text(claim.querySelector(".card-category-badge")),
          }
        : null,
      counters,
      puzzle: puzzleMatch ? { revealed: Number(puzzleMatch[1]), total: Number(puzzleMatch[2]) } : null,
      toasts: Array.isArray(window.__storyquestNahumiaToasts) ? [...window.__storyquestNahumiaToasts] : [],
    };
  });

async function drawCard(page) {
  const button = page.locator(".deck-card button");
  await button.and(page.locator(":not([disabled])")).waitFor({ state: "visible", timeout: 15000 });
  await button.tap();
  return waitFor(
    async () => {
      const board = await readBoard(page);
      if (board.claim) return board;
      const error = board.toasts.find(toast => /تعذّر|لا يوجد|فشل|خطأ/.test(toast) && !toast.startsWith("تم سحب"));
      if (error) throw new Error(error);
      return null;
    },
    { label: "a drawn card", timeout: 20000 }
  );
}

const placeCard = async page => {
  await page.locator('.claimed-card button:has-text("وضع على الصورة")').tap();
  await waitFor(async () => !(await readBoard(page)).claim, { label: "the placement to resolve" });
};

const returnCard = async page => {
  await page.locator('.claimed-card button:has-text("إرجاع")').tap();
  await waitFor(async () => !(await readBoard(page)).claim, { label: "the card to return to the deck" });
};

function sqlClient(baseUrl, token) {
  return async (sql, params = []) => {
    const response = await fetch(`${baseUrl}${SUPABASE_PREFIX}/__test__/sql`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-storyquest-test-token": token },
      body: JSON.stringify({ sql, params }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(`SQL endpoint answered ${response.status}: ${payload.message}`);
    return payload.rows ?? [];
  };
}

// ---------------------------------------------------------------------------
// Admin interface
// ---------------------------------------------------------------------------
async function inspectContentStudio(page, baseUrl) {
  log("admin: opening the Content Studio");
  await page.goto(`${baseUrl}/workspace/content`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "القصص والمراحل" }).waitFor({ timeout: 30000 }).catch(async error => {
    console.log(`[nahumia-debug] content page text: ${(await page.locator("body").innerText()).slice(0, 1500)}`);
    throw error;
  });

  const storyItem = page.locator(".studio-story-item", { hasText: "نحميا" });
  await storyItem.waitFor({ timeout: 30000 });
  const storyLabel = (await storyItem.innerText()).replace(/\s+/g, " ");
  check(
    /6\s*مراحل/.test(storyLabel) && /240\s*كروت/.test(storyLabel),
    "the library lists Nahumia as 6 stages and 240 cards",
    storyLabel
  );
  await storyItem.click();
  await page.locator(".studio-editor__header h3", { hasText: "نحميا" }).waitFor({ timeout: 30000 });

  const stageTab = page.locator(".studio-tab", { hasText: "المراحل" });
  check(/6/.test((await stageTab.innerText()) || ""), "the stages tab counts 6 stages", await stageTab.innerText());
  await stageTab.click();
  await page.locator(".studio-stage-row").first().waitFor({ timeout: 30000 });

  const stages = await page.locator(".studio-stage-row").evaluateAll(nodes =>
    nodes.map(node => (node.textContent || "").replace(/\s+/g, " ").trim())
  );
  check(stages.length === 6, "the admin lists all six stages", String(stages.length));
  const titles = [STAGE_ONE_TITLE, STAGE_TWO_TITLE, "التخطيط والبدء في العمل", "المقاومة والتهديد", "الإصلاح الداخلي", "التجديد والفرح"];
  for (const [index, title] of titles.entries()) {
    check(
      stages[index]?.includes(title),
      `stage ${index + 1} is "${title}"`,
      stages[index]
    );
  }
  for (const [index, row] of stages.entries()) {
    check(
      /4\s*فئات مهيّأة/.test(row),
      `stage ${index + 1} has 4 configured categories`,
      row
    );
    check(
      /40\s*كروت مرتبطة/.test(row),
      `stage ${index + 1} has 40 linked cards`,
      row
    );
    const limitMatches = row.match(/5\/5/g) ?? [];
    check(
      limitMatches.length === 4,
      `stage ${index + 1} shows four 5/5 category limits`,
      `${limitMatches.length} found`
    );
  }

  const cardsTab = page.locator(".studio-tab", { hasText: "الكروت" });
  check(/240/.test((await cardsTab.innerText()) || ""), "the cards tab counts 240 cards", await cardsTab.innerText());
  await cardsTab.click();
  await page.locator(".studio-card-row").first().waitFor({ timeout: 30000 });

  const filters = await page.locator(".category-filter").evaluateAll(nodes =>
    nodes.map(node => (node.textContent || "").replace(/\s+/g, " ").trim())
  );
  check(filters.some(filter => /كل الكروت\s*240/.test(filter)), "the card library shows all 240 cards", filters.join(" | "));
  for (const [name, expected] of [["صلاة", 60], ["موقف", 60], ["استجابة", 60], ["حاضرا", 60]]) {
    check(
      filters.some(filter => filter.includes(name) && new RegExp(`\\b${expected}\\b`).test(filter)),
      `the ${name} filter shows ${expected} cards`,
      filters.join(" | ")
    );
  }

  const firstCards = await page.locator(".studio-card-row").evaluateAll(nodes =>
    nodes.slice(0, 6).map(node => ({
      title: (node.querySelector("strong")?.textContent || "").replace(/\s+/g, " ").trim(),
      body: (node.querySelector("p")?.textContent || "").replace(/\s+/g, " ").trim(),
    }))
  );
  check(firstCards.length > 0, "the card library renders card rows", String(firstCards.length));
  for (const [index, card] of firstCards.entries()) {
    check(
      card.title.length > 8 && !/·\s*\d+$/.test(card.title),
      `card ${index + 1} has meaningful text instead of a generic title`,
      card.title
    );
    check(card.body === "" || card.body !== card.title, `card ${index + 1} does not repeat its title as body`, card.body);
  }
}

// ---------------------------------------------------------------------------
// Gameplay
// ---------------------------------------------------------------------------
async function playStage(page) {
  log("gameplay: reading the category panel");
  const initial = await waitFor(
    async () => {
      const board = await readBoard(page);
      return board.counters.length ? board : null;
    },
    { label: "the category panel", timeout: 30000 }
  );
  check(initial.counters.length === 4, "the board shows four category counters", String(initial.counters.length));
  for (const counter of initial.counters) {
    check(
      counter.accepted === 0 && counter.required === 5 && counter.max === 5,
      `the ${counter.name} counter starts at 0 / 5 with maximum 5`,
      JSON.stringify(counter)
    );
  }
  const names = initial.counters.map(counter => counter.name);
  check(
    ["صلاة", "موقف", "استجابة", "حاضرا"].every(name => names.includes(name)),
    "the counters are the four seeded categories",
    names.join(", ")
  );

  let rejectionChecked = false;
  let puzzleFullyRevealed = false;
  for (let step = 0; step < 200; step += 1) {
    const board = await readBoard(page);
    if (board.stageLabel === "STAGE 2") break;
    const allFull = board.counters.length === 4 && board.counters.every(counter => counter.accepted >= counter.required);
    if (allFull) break;

    if (board.claim) {
      const counter = board.counters.find(item => item.name === board.claim.category);
      if (counter && counter.accepted >= counter.required) await returnCard(page);
      else await placeCard(page);
    } else {
      const drawn = await drawCard(page);
      const counter = drawn.counters.find(item => item.name === drawn.claim.category);
      if (counter && counter.accepted >= counter.required) {
        await returnCard(page);
      } else {
        await placeCard(page);
      }
    }

    const after = await readBoard(page);
    if (!puzzleFullyRevealed && after.puzzle?.revealed === after.puzzle?.total && after.puzzle.total > 0) {
      puzzleFullyRevealed = true;
      check(
        after.puzzle.revealed === 9,
        "the 3x3 puzzle is fully revealed after 9 accepted cards, while the stage continues",
        JSON.stringify(after.puzzle)
      );
    }
    const prayer = after.counters.find(counter => counter.name === "صلاة");
    if (!rejectionChecked && prayer && prayer.accepted >= prayer.required) {
      rejectionChecked = true;
      log("gameplay: placing a sixth PRAYER card after its category is full");
      let rejection = null;
      for (let attempt = 0; attempt < 40 && !rejection; attempt += 1) {
        const current = await readBoard(page);
        if (!current.claim) {
          const next = await drawCard(page);
          if (next.claim.category !== "صلاة") {
            await returnCard(page);
            continue;
          }
        }
        await placeCard(page);
        rejection = await waitFor(
          async () => (await readBoard(page)).toasts.find(toast => toast.includes("هذه المجموعة اكتملت")) ?? null,
          { label: "the category-full toast", timeout: 10000 }
        ).catch(() => null);
      }
      check(rejection === REJECTION_MESSAGE, "a sixth card from the same category is rejected", String(rejection));
      const afterReject = await readBoard(page);
      const prayerAfter = afterReject.counters.find(counter => counter.name === "صلاة");
      check(
        prayerAfter?.accepted === 5 && prayerAfter.full,
        "the rejected card does not raise the category counter",
        JSON.stringify(prayerAfter)
      );
      check(!afterReject.claim, "the rejected card leaves the claim panel");
    }
  }

  const finished = await waitFor(
    async () => {
      const board = await readBoard(page);
      return board.stageLabel === "STAGE 2" ? board : null;
    },
    { label: "stage 2 to become active", timeout: 30000 }
  );
  check(
    finished.heading === STAGE_TWO_TITLE,
    "completing 20 accepted cards completes stage 1 and activates stage 2",
    finished.heading
  );
  check(
    finished.toasts.includes("اكتملت المرحلة! ننتقل إلى المرحلة التالية."),
    "the stage-completion toast is shown",
    finished.toasts.join(" | ")
  );
  check(puzzleFullyRevealed, "stage 1 revealed its whole 3x3 puzzle before completing");
  check(
    finished.puzzle?.revealed === 0 && finished.puzzle?.total === 9,
    "stage 2 starts with a fresh 0/9 puzzle",
    JSON.stringify(finished.puzzle)
  );
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
let stack = null;
let browser = null;
let exitCode = 0;

try {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const testSqlToken = randomBytes(32).toString("hex");
  const sql = sqlClient(baseUrl, testSqlToken);

  log("starting the local stack with the Nahumia seed");
  stack = spawn(process.execPath, [path.join(ROOT, "scripts", "local-browser-stack.mjs"), "--port", String(port)], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, STORYQUEST_LOCAL_SQL_TOKEN: testSqlToken, STORYQUEST_SEED_NAHUMIA: "1" },
  });
  stack.stdout.on("data", chunk => process.stdout.write(`  ${chunk}`));
  stack.stderr.on("data", chunk => process.stderr.write(`  ${chunk}`));

  await waitFor(
    async () => (await fetch(`${baseUrl}/api/config`)).ok,
    { label: "the local stack to answer /api/config", timeout: 120000, interval: 500 }
  );

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(TOAST_RECORDER);

  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  await page.getByLabel(/البريد الإلكتروني/).fill(HOST_EMAIL);
  await page.getByLabel(/كلمة المرور/).fill(HOST_PASSWORD);
  await page.getByRole("button", { name: /تسجيل الدخول/ }).click();
  await page.waitForURL(/\/workspace/, { timeout: 30000 });

  await inspectContentStudio(page, baseUrl);

  log("host: creating a room from the Nahumia story");
  await page.goto(`${baseUrl}/workspace/rooms`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "غرف اللعب واللوبي" }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: /غرفة جديدة/ }).click();
  await page.getByLabel("اسم الغرفة").fill("جلسة نحميا الآلية");
  const storySelect = page.getByLabel("القصة");
  const nahumiaValue = await storySelect.locator("option", { hasText: "نحميا" }).first().getAttribute("value");
  if (!nahumiaValue) throw new Error("Nahumia was not offered as a published story");
  await storySelect.selectOption(nahumiaValue);
  await page.getByLabel("عدد الفرق").fill("2");
  await page.getByLabel("لاعبون لكل فريق").fill("2");
  await page.getByRole("button", { name: /إنشاء الغرفة/ }).click();
  const code = await waitFor(
    async () => {
      const text = await page.locator(".room-share strong").first().textContent().catch(() => null);
      return text ? text.trim() : null;
    },
    { label: "the created room code" }
  );
  log(`room ${code}`);

  const join = async (target, displayName) => {
    await target.goto(`${baseUrl}/join/${code}`, { waitUntil: "domcontentloaded" });
    await target.getByPlaceholder("اكتب اسمك هنا").fill(displayName);
    await target.getByRole("button", { name: /دخول اللوبي/ }).click();
    await target.locator(".room-team__players span").first().waitFor({ timeout: 30000 });
    const ready = target.getByRole("button", { name: /أنا مستعد/ });
    if (await ready.count()) await ready.click();
    await waitFor(
      async () => {
        const nodes = await target.locator(".room-team__players span").evaluateAll(items =>
          items.map(node => ({ text: node.textContent || "", ready: node.classList.contains("is-ready") }))
        );
        return nodes.find(node => node.text.includes(displayName) && node.ready) ?? null;
      },
      { label: `${displayName} to be ready`, timeout: 30000 }
    );
  };

  const hostLobby = await context.newPage();
  hostLobby.on("pageerror", error => errors.push(error.message));
  await hostLobby.addInitScript(TOAST_RECORDER);
  await join(hostLobby, HOST_DISPLAY_NAME);

  const guestContext = await browser.newContext({ viewport: { width: 1440, height: 960 }, isMobile: true, hasTouch: true });
  const guestLobby = await guestContext.newPage();
  guestLobby.on("pageerror", error => errors.push(error.message));
  await join(guestLobby, GUEST_DISPLAY_NAME);

  await page.locator(".room-list-item", { hasText: code }).click();
  await page.getByRole("button", { name: /بدء الجلسة/ }).click();
  for (const [label, target] of [["host", hostLobby], ["guest", guestLobby]]) {
    await target.waitForURL(/\/play\//, { timeout: 45000 }).catch(() => {
      throw new Error(`${label} did not reach the game board`);
    });
    await target.locator(".game-main-card").waitFor({ timeout: 30000 });
  }

  await playStage(hostLobby);

  log("database: checking the persisted stage");
  const room = await sql("select id from public.game_rooms where code = $1", [code]);
  const roomId = room[0].id;
  const perCategory = await sql(
    `select categories.code, count(*)::int as accepted
       from public.accepted_stage_cards accepted
       join public.card_categories categories on categories.id = accepted.category_id
      where accepted.game_room_id = $1
      group by 1 order by 1`,
    [roomId]
  );
  check(perCategory.length === 4, "the database recorded all four categories", JSON.stringify(perCategory));
  for (const row of perCategory) {
    check(row.accepted === 5, `${row.code} accepted exactly five cards`, JSON.stringify(row));
  }
  const total = perCategory.reduce((sum, row) => sum + Number(row.accepted), 0);
  check(total === 20, "the stage accepted exactly 20 cards", String(total));

  const progress = await sql(
    `select stages.stage_number, progress.status, progress.revealed_pieces, progress.total_pieces
       from public.team_stage_progress progress
       join public.story_stages stages on stages.id = progress.stage_id
      where progress.session_id = (select id from public.game_sessions where room_id = $1)
        and progress.status = 'completed'`,
    [roomId]
  );
  check(
    progress.length === 1 && progress[0].stage_number === 1 && progress[0].revealed_pieces === progress[0].total_pieces,
    "stage 1 is completed with the whole puzzle revealed",
    JSON.stringify(progress)
  );

  if (errors.length) {
    log(`page errors: ${errors.join(" | ")}`);
    failures.push(...errors.map(error => `page error — ${error}`));
  }
} catch (error) {
  failures.push(`scenario aborted — ${error.message}`);
  log(`aborted: ${error.message}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (stack) {
    stack.kill("SIGTERM");
    await sleep(800);
    if (stack.exitCode === null) stack.kill("SIGKILL");
  }
}

console.log("");
if (failures.length) {
  console.log(`[nahumia] FAILED — ${failures.length} problem(s):`);
  for (const failure of failures) console.log(`  - ${failure}`);
  exitCode = 1;
} else {
  console.log("[nahumia] PASSED — admin content and gameplay verified.");
}
process.exit(exitCode);
