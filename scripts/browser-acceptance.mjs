#!/usr/bin/env node
// Browser acceptance run for the category-based card management feature.
//
//   node scripts/browser-acceptance.mjs                 # starts its own stack
//   node scripts/browser-acceptance.mjs --url http://127.0.0.1:3000
//   node scripts/browser-acceptance.mjs --headed --screenshots artifacts/acceptance
//
// This is the run that was previously driven by hand through a cloud browser.
// It now happens locally with Playwright against `scripts/local-browser-stack.mjs`,
// so nothing needs to be clicked through manually and no production system is
// touched.
//
// What is real: the built SPA, tRPC, the Worker router and its repository layer,
// the ROOM_COORDINATOR Durable Object and its room channel, and the PostgreSQL
// migrations and `sq_*` gameplay functions. What is emulated: only the Supabase
// HTTP surface (`scripts/lib/local-supabase.mjs`: PGlite + PostgREST + GoTrue).
//
// The scenario mirrors a real session: a super-admin host signs in, creates a
// room from the studio with two teams, joins it, two guests join and ready up,
// the host starts the countdown, and the three players then play until the whole
// room completes. The run proves, in the UI and then in the database:
//
//   * per-stage category limits render with accepted / required / max;
//   * the `maximum` stage accepts one card beyond the required target;
//   * a card from a now-full category is rejected with the exact Arabic message
//     and goes back to the shared deck;
//   * the rejected card is not scored, not revealed, and does not raise the
//     category counter;
//   * a full room reaches the results screen, grouped by category;
//   * the database agrees: per-team category progress, completed stages and a
//     clean set of claims.
//
// Determinism note: the deck draw is random, so the run reacts to what the UI
// shows — it returns cards it does not need instead of placing them — and it
// fills PRAYER to its ceiling first because that is where the rejection lives.
// No gameplay or scoring rule is changed for the test.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = path.resolve(import.meta.dirname, "..");

// Some sandboxes have no root, so Chromium cannot use the system libraries and
// fonts. `~/chromium-deps` (lib/ and etc/fonts.conf) is the private fallback
// those environments install; when it exists, point Playwright's Chromium at it
// so this script runs with a plain `node scripts/browser-acceptance.mjs`.
const chromiumDeps = process.env.HOME ? path.join(process.env.HOME, "chromium-deps") : null;
if (chromiumDeps && existsSync(path.join(chromiumDeps, "lib"))) {
  process.env.LD_LIBRARY_PATH = [path.join(chromiumDeps, "lib"), process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":");
  const fontsConf = path.join(chromiumDeps, "etc", "fonts.conf");
  if (!process.env.FONTCONFIG_FILE && existsSync(fontsConf)) process.env.FONTCONFIG_FILE = fontsConf;
}

const SUPABASE_PREFIX = "/local-supabase";
const HOST_EMAIL = "host@storyquest.test";
const HOST_PASSWORD = "storyquest-host-password";
const REJECTION_MESSAGE = "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.";
const COMPLETION_TOAST = "اكتملت الرحلة بالكامل!";
const MISSION_BRIEF = "مهمتكم: اكشفوا صورة النور قطعة بعد قطعة.";
const CHAPTER_OBJECTIVE = "اجمعوا بطاقات الفصل الصحيحة";
const STORY_CONCLUSION = "عادت الحكاية كاملة بفضل تعاونكم.";

const argv = process.argv.slice(2);
const has = name => argv.includes(`--${name}`);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
};

const screenshotsDir = option("screenshots", null);
const baseUrlOption = option("url", null);
const headless = !has("headed");

const log = message => console.log(`[acceptance] ${message}`);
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

async function waitFor(task, { label = "condition", timeout = 20000, interval = 200 } = {}) {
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

// ---------------------------------------------------------------------------
// Stack lifecycle
// ---------------------------------------------------------------------------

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

function buildStaticIfNeeded() {
  const entry = path.join(ROOT, "dist", "public", "index.html");
  if (existsSync(entry)) return;
  if (has("no-build")) throw new Error("dist/public is missing — run `pnpm build:static` first");
  log("dist/public is missing; building the SPA with `pnpm build:static`");
  const build = spawnSync("corepack", ["pnpm", "build:static"], { cwd: ROOT, stdio: "inherit" });
  if (build.status !== 0) throw new Error("`pnpm build:static` failed");
}

async function startStack(port, testSqlToken) {
  const child = spawn(
    process.execPath,
    [path.join(ROOT, "scripts", "local-browser-stack.mjs"), "--port", String(port)],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, STORYQUEST_LOCAL_SQL_TOKEN: testSqlToken },
    }
  );
  child.stdout.on("data", chunk => process.stdout.write(`  ${chunk}`));
  child.stderr.on("data", chunk => process.stderr.write(`  ${chunk}`));
  child.once("exit", code => {
    if (code !== null && code !== 0) log(`stack exited with code ${code}`);
  });
  return child;
}

async function waitForStack(baseUrl, timeout = 90000) {
  await waitFor(
    async () => {
      const response = await fetch(`${baseUrl}/api/config`, { headers: { accept: "application/json" } });
      return response.ok;
    },
    { label: "the local stack to answer /api/config", timeout, interval: 500 }
  );
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

const TOAST_RECORDER = () => {
  // The game's sound manager records which cues it played when this list exists.
  window.__elioraSoundLog = window.__elioraSoundLog ?? [];
  const key = "__storyquestAcceptanceToasts";
  window[key] = window[key] ?? [];
  const collect = () => {
    document.querySelectorAll("[data-sonner-toast]").forEach(node => {
      const text = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (text && !window[key].includes(text)) window[key].push(text);
    });
    // A picture completed on screen (the seams fade, a light sweeps across).
    if (document.querySelector('.puzzle-board[data-completing="true"][data-complete="true"]')) window.__puzzleCompleted = true;
    // Teammate cues on the picture last a moment; keep every one seen.
    window.__teammateCues = window.__teammateCues ?? [];
    document.querySelectorAll('[data-testid="teammate-cue"]').forEach(node => {
      const text = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (text && !window.__teammateCues.includes(text)) window.__teammateCues.push(text);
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
    const drawButton = document.querySelector(".card-deck__draw");
    return {
      results: Boolean(document.querySelector(".results-shell")),
      canDraw: Boolean(drawButton && !drawButton.disabled),
      heading: text(document.querySelector(".results-shell h1")),
      team: text(document.querySelector(".game-team-head strong")),
      deckCount: Number(text(document.querySelector("[data-testid=\"deck-count\"]")) ?? 0),
      claim: claim
        ? {
            title: text(claim.querySelector("h2")),
            category: text(claim.querySelector(".card-category-badge")),
          }
        : null,
      counters,
      toasts: Array.isArray(window.__storyquestAcceptanceToasts)
        ? [...window.__storyquestAcceptanceToasts]
        : [],
    };
  });

// Every page the scenario opens, for a screenshot of each when it aborts.
const OPEN_PAGES = [];

async function openPage(browser, label, errors) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(`${label}: ${error.message}`));
  page.on("console", message => {
    if (message.type() === "error") errors.push(`${label} console: ${message.text()}`);
  });
  await page.addInitScript(TOAST_RECORDER);
  OPEN_PAGES.push({ label, page });
  return page;
}

async function readReadyPlayer(page, displayName) {
  return page.locator(".room-team__players span").evaluateAll((nodes, name) => {
    const player = nodes.find(node => (node.textContent || "").includes(name));
    return player
      ? {
          found: true,
          ready: player.classList.contains("is-ready"),
          text: (player.textContent || "").replace(/\s+/g, " ").trim(),
          title: player.getAttribute("title"),
        }
      : { found: false, ready: false, text: null, title: null };
  }, displayName);
}

function findPlayerId(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = findPlayerId(item);
      if (found !== null) return found;
    }
    return null;
  }
  if (Number.isInteger(payload.playerId) && payload.playerId > 0) return payload.playerId;
  for (const value of Object.values(payload)) {
    const found = findPlayerId(value);
    if (found !== null) return found;
  }
  return null;
}

// Colours of the nine cells of the acceptance stage image (row-major).
const STAGE_IMAGE_CELLS = ["#c0392b", "#27ae60", "#2980b9", "#8e44ad", "#d35400", "#16a085", "#f1c40f", "#2c3e50", "#e84393"];

const RESPONSIVE_VIEWPORTS = [
  [320, 568], [360, 800], [375, 812], [390, 844], [412, 915],
  [430, 932], [768, 1024], [1024, 1366], [1366, 768], [1920, 1080],
];

async function auditResponsive(page, label) {
  const issues = [];
  const smallTargets = [];
  for (const [width, height] of RESPONSIVE_VIEWPORTS) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const root = document.documentElement;
      const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
      const intersectsViewport = node => {
        const box = node.getBoundingClientRect();
        return box.right > 0 && box.bottom > 0 && box.left < root.clientWidth && box.top < root.clientHeight;
      };
      const dialog = [...document.querySelectorAll(".room-modal, .studio-modal, [role=dialog]")].find(visible);
      const rect = dialog?.getBoundingClientRect();
      const smallControls = [...document.querySelectorAll("button, a[href], input, select, textarea, [role=button]")]
        .filter(node => visible(node) && intersectsViewport(node))
        .map(node => {
          const box = node.getBoundingClientRect();
          return {
            label: (node.getAttribute("aria-label") || node.textContent || node.tagName).trim().slice(0, 40),
            tag: node.tagName.toLowerCase(),
            className: String(node.className?.baseVal ?? node.className ?? "").slice(0, 50),
            href: node instanceof HTMLAnchorElement ? node.getAttribute("href") : null,
            width: Math.round(box.width),
            height: Math.round(box.height),
          };
        })
        .filter(box => box.width < 40 || box.height < 40);
      const safeAreaProbe = document.createElement("div");
      safeAreaProbe.style.cssText = "position:fixed;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);visibility:hidden";
      document.body.append(safeAreaProbe);
      const safeArea = getComputedStyle(safeAreaProbe);
      const safeInsets = [safeArea.paddingTop, safeArea.paddingRight, safeArea.paddingBottom, safeArea.paddingLeft];
      safeAreaProbe.remove();
      const overflowingElements = [...document.body.querySelectorAll("*")]
        .filter(visible)
        .map(node => {
          const box = node.getBoundingClientRect();
          return { tag: node.tagName, className: String(node.className?.baseVal ?? node.className ?? "").slice(0, 80), left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width) };
        })
        .filter(box => box.left < -1 || box.right > root.clientWidth + 1)
        .sort((a, b) => Math.max(Math.abs(a.left), a.right - root.clientWidth) - Math.max(Math.abs(b.left), b.right - root.clientWidth))
        .slice(-5);
      return {
        viewportWidth: root.clientWidth,
        documentWidth: root.scrollWidth,
        documentHeight: root.scrollHeight,
        viewportHeight: root.clientHeight,
        dialogBounds: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null,
        smallControls,
        safeInsets,
        overflowingElements,
      };
    });
    if (layout.documentWidth > layout.viewportWidth + 1) {
      issues.push(`${width}x${height}: horizontal overflow ${layout.documentWidth - layout.viewportWidth}px (elements: ${JSON.stringify(layout.overflowingElements)})`);
    }
    if (layout.dialogBounds) {
      const box = layout.dialogBounds;
      if (box.left < -1 || box.right > layout.viewportWidth + 1 || box.top < -1 || box.bottom > layout.viewportHeight + 1) {
        issues.push(`${width}x${height}: dialog outside viewport ${JSON.stringify(box)}`);
      }
    }
    if (layout.smallControls.length) {
      smallTargets.push(`${width}x${height}: ${layout.smallControls.length} visible controls under 40px (sample: ${layout.smallControls.slice(0, 3).map(item => `${item.label} ${item.width}x${item.height} <${item.tag}${item.className ? `.${item.className}` : ""}${item.href ? ` href=${item.href}` : ""}>`).join(", ")})`);
    }
  }

  // Exercise logical layout at representative phone, tablet and desktop widths.
  const originalDir = await page.locator("html").getAttribute("dir");
  for (const [width, height] of [RESPONSIVE_VIEWPORTS[0], RESPONSIVE_VIEWPORTS[6], RESPONSIVE_VIEWPORTS[8]]) {
    await page.setViewportSize({ width, height });
    await page.locator("html").evaluate(node => { node.dir = "ltr"; });
    const ltrWidth = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (ltrWidth > 1) issues.push(`${width}x${height}: LTR horizontal overflow ${ltrWidth}px`);
    await page.locator("html").evaluate((node, dir) => { if (dir) node.dir = dir; else node.removeAttribute("dir"); }, originalDir);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const firstInput = page.locator("input:visible").first();
  if (await firstInput.count()) {
    // Focusing the field that already has focus does not scroll to it, so
    // start from nothing focused, as a person tapping into the form would.
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    await firstInput.focus();
    const focused = await page.evaluate(() => {
      const node = document.activeElement;
      if (!(node instanceof HTMLElement)) return { visible: false, detail: "nothing focused" };
      const rect = node.getBoundingClientRect();
      return {
        visible: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
        detail: `<${node.tagName.toLowerCase()}${node.className ? `.${String(node.className).split(" ")[0]}` : ""}> ${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)} in ${innerWidth}x${innerHeight}`,
      };
    });
    check(focused.visible, `${label} first form field remains visible when focused at 320x568`, focused.detail);
    await firstInput.evaluate(node => node.blur());
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  check(issues.length === 0, `${label} responsive overflow/dialog bounds across ${RESPONSIVE_VIEWPORTS.length} viewports`, issues.join("; "));
    if (smallTargets.length) log(`  note  ${label} small touch targets: ${smallTargets.slice(0, 3).join("; ")}`);
}

/** Closes any story moment (mission, chapter, discovery) covering the board. */
async function dismissStoryMoments(page) {
  for (let i = 0; i < 6; i += 1) {
    const button = page.locator('[data-testid^="story-moment-"] .button-gold');
    if (!(await button.isVisible().catch(() => false))) return;
    await button.click();
    await page.waitForTimeout(250);
  }
}

async function drawCard(page) {
  await dismissStoryMoments(page);
  // A card already in hand comes first. The draw before this one can return
  // early: in a stage room the board has no category counters, so in the
  // moment between the tap and the drawn card it looks like a team waiting for
  // the others; the card then shows up and the draw button stays disabled.
  const holding = await readBoard(page);
  if (holding.claim) return holding;
  const button = page.locator(".card-deck__draw");
  // The button is disabled while the team has no active stage (its stage is done
  // and it is waiting for the other team), so make that state explicit instead
  // of burning 30s on Playwright's click retry.
  const enabled = await button
    .and(page.locator(":not([disabled])"))
    .waitFor({ state: "visible", timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  if (!enabled) {
    // The card from the previous tap can still arrive while we wait.
    const board = await readBoard(page);
    if (board.claim) return board;
    throw new Error(`the deck draw button never became enabled (${JSON.stringify(board)})`);
  }
  // Toasts accumulate over the whole run: judge only the ones this draw raised.
  const toastsBefore = (await readBoard(page)).toasts.length;
  // A story moment (another player's move completed a chapter) can open just
  // as the player reaches for the deck; close it first, as a player would.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await button.tap({ timeout: 5000 });
      break;
    } catch (error) {
      // A teammate's or the other team's last move can finish this team's
      // stages (or the whole story) in the meantime: then there is nothing
      // left to draw, and the caller moves on.
      const board = await readBoard(page);
      if (board.results || teamFinished(board) || teamWaiting(board)) return board;
      if (attempt === 3) throw error;
      await dismissStoryMoments(page);
    }
  }
  return waitFor(
    async () => {
      const board = await readBoard(page);
      if (board.claim) return board;
      // The draw can be refused legitimately in a two-team race: the other
      // team's last move ended the story, or a teammate's move finished this
      // team's stage. Then there is nothing to draw and the caller moves on.
      if (board.results || teamFinished(board) || teamWaiting(board)) return board;
      const fresh = board.toasts.slice(toastsBefore);
      // The refusal toast can arrive before the board shows why (TEAM_COMPLETED,
      // DECK_EMPTY, GAME_NOT_ACTIVE once the story ended): same outcome.
      if (fresh.some(toast => /أكمل فريقك القصة|لا توجد كروت متاحة|الجلسة غير نشطة/.test(toast))) return board;
      // Any other refusal fails at once with its message instead of waiting
      // out the timeout behind a toast the pattern did not know.
      const error = fresh.find(
        toast => /تعذّر|لا يوجد|فشل|خطأ|معك كارت/.test(toast) && !toast.startsWith("تم سحب")
      );
      if (error) throw new Error(error);
      return null;
    },
    { label: "a drawn card", timeout: 20000 }
  );
}

// A tap that lands while the freshly drawn card is still flipping in can be
// swallowed; tap again (the server side is idempotent) before giving up.
async function resolveHeldCard(page, buttonText, label) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await dismissStoryMoments(page);
    // A story moment opening at that instant covers the card: retry the tap.
    const tapped = await page
      .locator(`.claimed-card button:has-text("${buttonText}")`)
      .tap({ timeout: attempt < 3 ? 5000 : 30000 })
      .then(() => true)
      .catch(error => {
        if (attempt === 3) throw error;
        return false;
      });
    if (!tapped) continue;
    const resolved = await waitFor(async () => !(await readBoard(page)).claim, { label, timeout: attempt < 3 ? 6000 : 20000 })
      .then(() => true)
      .catch(error => {
        if (attempt === 3) throw error;
        return false;
      });
    if (resolved) return;
    log(`  note  ${label}: tap #${attempt} did not register, tapping again`);
  }
}

const placeCard = page => resolveHeldCard(page, "وضع على الصورة", "the placement to resolve");

const returnCard = page => resolveHeldCard(page, "إرجاع", "the card to return to the deck");

const teamFinished = board =>
  board.counters.length > 0 && board.counters.every(counter => counter.accepted >= counter.required);

// A team whose stage is complete shows no stage progress and no category
// counters while the other team catches up; its draw button is disabled.
const teamWaiting = board => !board.canDraw && board.counters.length === 0;

// ---------------------------------------------------------------------------
// Database view (read-only, through the same origin the browser uses)
// ---------------------------------------------------------------------------

function sqlClient(baseUrl, testSqlToken) {
  return async (sql, params = []) => {
    const response = await fetch(`${baseUrl}${SUPABASE_PREFIX}/__test__/sql`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-storyquest-test-token": testSqlToken,
      },
      body: JSON.stringify({ sql, params }),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(`SQL endpoint answered ${response.status}: ${payload.message ?? JSON.stringify(payload)}`);
    }
    return payload.rows ?? [];
  };
}

// ---------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------

async function runScenario({ baseUrl, browser, screenshots, testSqlToken }) {
  const errors = [];
  const sql = sqlClient(baseUrl, testSqlToken);
  const url = pathname => `${baseUrl}${pathname}`;
  const shot = async (page, name) => {
    if (!screenshots) return;
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, name), fullPage: true });
    // A phone-sized capture of the same state, for design review.
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 412, height: 915 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Let layout transitions (the workspace drawer slides off-canvas) settle.
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(screenshots, name.replace(/\.png$/, "-phone.png")) });
    if (viewport) await page.setViewportSize(viewport);
  };

  const categories = await sql("select id, code, name_ar from public.card_categories order by id");
  const prayer = categories.find(category => category.code === "PRAYER");
  if (!prayer) throw new Error("the PRAYER category is missing from the seeded schema");

  // ---- Host: sign in and create the room from the studio -------------------
  log("host: signing in");
  const host = await openPage(browser, "host", errors);
  await host.goto(url("/"), { waitUntil: "domcontentloaded" });
  await host.locator("form").first().waitFor({ timeout: 30000 });
  await shot(host, "00-landing.png");
  await host.goto(url("/login"), { waitUntil: "domcontentloaded" });
  await auditResponsive(host, "login");
  await host.getByLabel(/البريد الإلكتروني/).fill(HOST_EMAIL);
  await host.getByLabel(/كلمة المرور/).fill(HOST_PASSWORD);
  await host.getByRole("button", { name: /تسجيل الدخول/ }).click();
  await host.waitForURL(/\/workspace/, { timeout: 30000 });
  await auditResponsive(host, "host administration dashboard");
  await host.getByRole("button", { name: "Switch to English layout" }).tap();
  check(
    (await host.locator("html").getAttribute("dir")) === "ltr" && (await host.locator("html").getAttribute("lang")) === "en",
    "the actual English-layout toggle sets LTR direction and English document language"
  );
  await auditResponsive(host, "host administration dashboard (English LTR layout)");
  // The toggle names the language it switches to, so the English layout labels it
  // "Switch to Arabic" while the Arabic layout keeps the Arabic wording.
  await host.getByRole("button", { name: /التبديل إلى العربية|Switch to Arabic/ }).tap();

  // ---- Super admin: users, roles and the activity log -----------------------
  log("super admin: managing users, roles and the activity log");
  await host.goto(url("/workspace/admin"), { waitUntil: "domcontentloaded" });
  await host.getByRole("heading", { name: "المستخدمون والصلاحيات والسجل" }).waitFor({ timeout: 30000 });
  const guestRow = host.locator(".admin-user", { hasText: "Guest Player" });
  await guestRow.waitFor({ timeout: 30000 });
  await auditResponsive(host, "admin users");
  check(
    await host.locator(".admin-user", { hasText: "Host Captain" }).locator("select").isDisabled(),
    "a super admin cannot change their own role from the console"
  );
  await host.locator(".admin-search input").fill("guest");
  await waitFor(async () => (await host.locator(".admin-user").count()) === 1, { label: "the user search to narrow the list" });
  await guestRow.locator("select").selectOption("game_host");
  await host.getByRole("alertdialog").waitFor({ timeout: 10000 });
  await shot(host, "23-admin-role-confirm.png");
  await host.getByRole("button", { name: /تأكيد التغيير/ }).click();
  const [guestProfile] = await waitFor(
    async () => {
      const rows = await sql(
        "select id, role from public.profiles where email = 'player@storyquest.test' and role = 'game_host'"
      );
      return rows.length ? rows : null;
    },
    { label: "the role change to reach the database" }
  );
  check(Boolean(guestProfile), "changing a role in the console updates the profile");
  const roleAudit = await sql(
    "select metadata from public.audit_events where action = 'user.role_changed' and entity_id = $1",
    [guestProfile.id]
  );
  check(
    roleAudit.length === 1 && roleAudit[0].metadata?.from === "player" && roleAudit[0].metadata?.to === "game_host",
    "the role change is recorded in the audit log with before and after",
    JSON.stringify(roleAudit)
  );
  await shot(host, "24-admin-users.png");

  // Sign-up needs no e-mail: the server creates the account ready to use, so
  // the person lands in the app at once, as a player. A sign-up that asked to
  // supervise reaches the console; the admin picks the role and approves.
  const applicant = await openPage(browser, "applicant", errors);
  await applicant.goto(url("/login"), { waitUntil: "domcontentloaded" });
  await applicant.getByRole("button", { name: /أنشئ حسابًا/ }).click();
  await applicant.getByLabel(/الاسم/).fill("Wants To Host");
  await applicant.getByLabel(/البريد الإلكتروني/).fill("wants-to-host@storyquest.test");
  await applicant.getByLabel(/كلمة المرور/).fill("applicant-pass-1");
  check(await applicant.locator('[data-testid="signup-request-supervisor"]').isChecked(), "the supervisor request is offered at sign-up");
  await applicant.locator('form button[type="submit"]').click();
  await applicant.waitForURL(/\/workspace/, { timeout: 30000 });
  const [signedUp] = await waitFor(
    async () => {
      const rows = await sql(
        `select p.role, u.email_confirmed_at is not null as confirmed, u.raw_app_meta_data ->> 'self_registered' as self_registered,
                (select count(*)::int from public.role_requests r where r.user_id = p.id and r.status = 'pending') as pending
           from public.profiles p join auth.users u on u.id = p.id where p.email = 'wants-to-host@storyquest.test'`
      );
      return rows.length ? rows : null;
    },
    { label: "the self-service sign-up to reach the database" }
  );
  check(
    signedUp.role === "player" && signedUp.confirmed && signedUp.self_registered === "true" && signedUp.pending === 1,
    "a sign-up without e-mail is a confirmed player with one pending supervisor request",
    JSON.stringify(signedUp)
  );
  await applicant.close();
  await host.goto(url("/workspace/admin"), { waitUntil: "domcontentloaded" });
  await host.getByRole("heading", { name: "المستخدمون والصلاحيات والسجل" }).waitFor({ timeout: 30000 });
  const request = host.locator('[data-testid="role-request"]', { hasText: "Wants To Host" });
  await request.waitFor({ timeout: 30000 });
  await request.locator(".admin-requests__unconfirmed").waitFor({ timeout: 30000 });
  check(true, "a self-registered applicant is shown to the admin as not verified");
  await auditResponsive(host, "admin supervisor requests");
  await shot(host, "24b-admin-role-request.png");
  await request.locator("select").selectOption("content_admin");
  await request.locator('[data-testid="role-request-approve"]').click();
  const [approved] = await waitFor(
    async () => {
      const rows = await sql(
        `select p.role, r.status, r.granted_role from public.role_requests r join public.profiles p on p.id = r.user_id
          where p.email = 'wants-to-host@storyquest.test' and r.status = 'approved'`
      );
      return rows.length ? rows : null;
    },
    { label: "the supervisor approval to reach the database" }
  );
  check(
    approved.role === "content_admin" && approved.granted_role === "content_admin",
    "approving a supervisor request grants the role the admin chose",
    JSON.stringify(approved)
  );
  await request.waitFor({ state: "detached", timeout: 30000 });
  check(
    (await sql("select count(*)::int as n from public.audit_events where action = 'user.role_request_approved'"))[0].n === 1,
    "the approval is recorded in the audit log"
  );

  await host.getByRole("tab", { name: /الأدوار والصلاحيات/ }).click();
  await host.locator(".admin-matrix tbody tr").first().waitFor({ timeout: 30000 });
  check(
    (await host.locator(".admin-matrix tbody tr").count()) === 7,
    "the permission matrix lists every enforced capability"
  );
  await auditResponsive(host, "admin roles and permissions");
  await shot(host, "25-admin-roles.png");

  await host.getByRole("tab", { name: /سجل النشاط/ }).click();
  await host.locator(".admin-event", { hasText: "غيّر دور مستخدم" }).first().waitFor({ timeout: 30000 });
  await auditResponsive(host, "admin activity log");
  await shot(host, "26-admin-audit.png");

  // The other account is now a game host: the console and its API must refuse it.
  const guestStaff = await openPage(browser, "guest staff", errors);
  await guestStaff.goto(url("/login"), { waitUntil: "domcontentloaded" });
  await guestStaff.getByLabel(/البريد الإلكتروني/).fill("player@storyquest.test");
  await guestStaff.getByLabel(/كلمة المرور/).fill("storyquest-player-password");
  await guestStaff.getByRole("button", { name: /تسجيل الدخول/ }).click();
  await guestStaff.waitForURL(/\/workspace/, { timeout: 30000 });
  // A new game host with no room yet: a starting point, not a wall of zeros.
  await guestStaff.getByTestId("dash-first-room").waitFor({ timeout: 30000 });
  check(
    (await guestStaff.getByTestId("dash-kpi").count()) === 1 &&
      (await guestStaff.getByTestId("dash-kpi").innerText()).includes("القصص المنشورة"),
    "a host without rooms sees the first-room message and only the published-stories number"
  );
  await auditResponsive(guestStaff, "host first-room dashboard");
  await guestStaff.getByTestId("dash-create-first-room").click();
  await guestStaff.getByLabel("اسم الغرفة").waitFor({ timeout: 30000 });
  check(/\/workspace\/rooms$/.test(new URL(guestStaff.url()).pathname + ""), "the first-room button opens the room form directly");
  await guestStaff.goto(url("/workspace/admin"), { waitUntil: "domcontentloaded" });
  await guestStaff.getByText("هذه الصفحة للمشرف العام فقط.").waitFor({ timeout: 30000 });
  const guestToken = await guestStaff.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.endsWith("-auth-token"));
    return key ? JSON.parse(localStorage.getItem(key) ?? "{}").access_token ?? null : null;
  });
  const authorized = { authorization: `Bearer ${guestToken}`, "content-type": "application/json" };
  const query = procedure =>
    guestStaff.request
      .get(url(`/api/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify({ json: {} }))}`), { headers: authorized })
      .then(response => response.status());
  const refused = {
    hasToken: Boolean(guestToken),
    list: await query("users.list"),
    audit: await query("admin.auditLog"),
    setRole: await guestStaff.request
      .post(url("/api/trpc/users.setRole"), {
        headers: authorized,
        data: { json: { userId: guestProfile.id, role: "super_admin" } },
      })
      .then(response => response.status()),
  };
  check(
    refused.hasToken && refused.list === 403 && refused.audit === 403 && refused.setRole === 403,
    "a game host is refused by the users, audit and role APIs (server-side, not just hidden)",
    JSON.stringify(refused)
  );
  check(
    (await sql("select role from public.profiles where id = $1", [guestProfile.id]))[0]?.role === "game_host",
    "the refused self-promotion left the role unchanged"
  );
  // A game host creates rooms, so it must see the published stories even
  // though the content studio's list is for content admins only.
  const hostStories = await guestStaff.request
    .get(url("/api/trpc/rooms.stories"), { headers: authorized })
    .then(async response => ({ status: response.status(), body: await response.json().catch(() => null) }));
  const publishedIds = (await sql("select id from public.stories where status = 'published' order by id")).map(row => Number(row.id));
  const listedIds = (hostStories.body?.result?.data?.json ?? []).map(story => Number(story.id)).sort((a, b) => a - b);
  check(
    hostStories.status === 200 && JSON.stringify(listedIds) === JSON.stringify(publishedIds) && publishedIds.length > 0,
    "a game host sees every published story for the room form",
    JSON.stringify({ status: hostStories.status, listedIds, publishedIds })
  );
  await guestStaff.close();

  // ---- Content: a real stage image through the stage editor ---------------
  // A portrait test card (900 × 1400, not the board's old 4:3 box) with nine
  // numbered colour cells, so the board can be checked pixel by pixel.
  log("content: uploading a portrait stage image through the stage editor");
  await host.goto(url("/workspace/content"), { waitUntil: "domcontentloaded" });
  await host.locator(".studio-story-item", { hasText: "رحلة النور" }).click();
  const stageImage = Buffer.from(
    await host.evaluate(cells => {
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 1400;
      const context = canvas.getContext("2d");
      cells.forEach((color, index) => {
        const row = Math.floor(index / 3);
        const column = index % 3;
        context.fillStyle = color;
        context.fillRect((column * 900) / 3, (row * 1400) / 3, 900 / 3 + 1, 1400 / 3 + 1);
        context.fillStyle = "#ffffff";
        context.font = "bold 120px sans-serif";
        context.textAlign = "center";
        context.fillText(String(index + 1), ((column + 0.5) * 900) / 3, ((row + 0.5) * 1400) / 3 - 90);
      });
      return canvas.toDataURL("image/png").split(",")[1];
    }, STAGE_IMAGE_CELLS),
    "base64"
  );
  // The story cover: uploaded in the story editor, then shown in the studio.
  await host.getByRole("button", { name: /تعديل القصة/ }).click();
  await host.locator(".studio-upload-field__input").first().setInputFiles({
    name: "cover.png",
    mimeType: "image/png",
    buffer: stageImage,
  });
  await host.locator(".studio-upload-field__success").first().waitFor({ timeout: 30000 });
  await host.getByRole("button", { name: /حفظ التعديلات/ }).click();
  const coverUrl = await waitFor(
    async () => (await sql("select cover_image_path from public.stories where title = $1", ["رحلة النور"]))[0]?.cover_image_path || null,
    { label: "the saved story cover", timeout: 20000 }
  );
  const coverShown = await waitFor(
    async () => {
      const shown = await host.locator(".studio-story-hero__visual--cover img").getAttribute("src").catch(() => null);
      return shown === coverUrl ? shown : null;
    },
    { label: "the cover image in the story overview", timeout: 20000 }
  );
  check(Boolean(coverShown), "the uploaded story cover is displayed in the content studio", coverUrl);
  await shot(host, "18-story-cover.png");

  await host.getByRole("button", { name: /^المراحل/ }).click();
  await host.getByRole("button", { name: "تعديل", exact: true }).first().click();
  await host.getByRole("heading", { name: "تعديل المرحلة" }).waitFor({ timeout: 20000 });
  await host.locator(".studio-upload-field__input").first().setInputFiles({
    name: "stage-portrait.png",
    mimeType: "image/png",
    buffer: stageImage,
  });
  await host.locator(".studio-upload-field__success").first().waitFor({ timeout: 30000 });
  // The lobby's blurred picture is made from the original automatically.
  await host.locator(".studio-upload-field__success").nth(1).waitFor({ timeout: 30000 });
  await shot(host, "18-stage-image-uploaded.png");
  // Desktop: the picture sits beside the text, visible without scrolling.
  {
    const viewport = host.viewportSize();
    await host.setViewportSize({ width: 1440, height: 900 });
    const layout = await host.evaluate(() => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const text = box(".stage-form-columns__text");
      const media = box(".stage-form-columns__media");
      const preview = box(".studio-upload-field__preview");
      return { text, media, preview, innerHeight: window.innerHeight };
    });
    check(
      Boolean(layout.text && layout.media) && layout.media.top < layout.text.bottom && Math.abs(layout.media.left - layout.text.left) > 200,
      "desktop stage editor: images and stage rules sit beside the text",
      JSON.stringify({ text: layout.text, media: layout.media })
    );
    check(
      Boolean(layout.preview) && layout.preview.top < layout.innerHeight && layout.preview.bottom > 0,
      "desktop stage editor: the uploaded picture is visible without scrolling",
      JSON.stringify(layout.preview)
    );
    await shot(host, "18-stage-editor-desktop.png");
    if (viewport) await host.setViewportSize(viewport);
  }
  await host.getByRole("button", { name: /حفظ المرحلة/ }).click();
  const stageImageUrl = await waitFor(
    async () => (await sql("select image_path from public.story_stages where title = $1", ["السور"]))[0]?.image_path || null,
    { label: "the saved stage image", timeout: 20000 }
  );
  check(
    stageImageUrl.startsWith(`${baseUrl}${SUPABASE_PREFIX}/storage/v1/object/public/story-artwork/content/`),
    "the stage stores the public Storage URL of the uploaded original",
    stageImageUrl
  );
  const storedImage = await fetch(stageImageUrl);
  const storedBytes = Buffer.from(await storedImage.arrayBuffer());
  check(
    storedImage.ok && storedImage.headers.get("content-type") === "image/png" && storedBytes.equals(stageImage),
    "Storage serves the exact uploaded bytes (no thumbnail or re-encode for a small image)",
    `${storedImage.status} ${storedImage.headers.get("content-type")} ${storedBytes.length}/${stageImage.length}`
  );

  const blurredUrl = (await sql("select blurred_image_path from public.story_stages where title = $1", ["السور"]))[0]
    ?.blurred_image_path;
  const blurredImage = blurredUrl ? await fetch(blurredUrl) : null;
  const blurredBytes = blurredImage ? Buffer.from(await blurredImage.arrayBuffer()) : Buffer.alloc(0);
  check(
    Boolean(blurredUrl) &&
      blurredUrl !== stageImageUrl &&
      blurredImage.ok &&
      blurredImage.headers.get("content-type") === "image/jpeg" &&
      blurredBytes.length > 0 &&
      blurredBytes.length < storedBytes.length,
    "saving a stage image also stores an automatically made blurred picture for the lobby",
    `${blurredUrl} ${blurredImage?.headers.get("content-type")} ${blurredBytes.length}`
  );
  // The numbers drawn on the original must be gone: neighbouring pixels of the
  // blurred picture differ only slightly (no sharp white digit edges remain).
  const sharpEdges = await host.evaluate(async source => {
    const bitmap = await createImageBitmap(await (await fetch(source)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let worst = 0;
    for (let y = 0; y < height; y += 1)
      for (let x = 1; x < width; x += 1) {
        const a = (y * width + x) * 4;
        const b = a - 4;
        worst = Math.max(worst, Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]));
      }
    return worst;
  }, blurredUrl);
  check(sharpEdges < 120, "the blurred picture keeps no sharp detail of the original", `max neighbour step ${sharpEdges}`);

  // ---- Admin Studio: a card previewed as a player will hold it -----------
  log("content: previewing a card as the player sees it");
  await host.getByRole("button", { name: /^الكروت/ }).click();
  await host.locator(".studio-row-actions").first().getByRole("button", { name: "تعديل" }).click();
  const cardPreview = host.locator('[data-testid="card-player-preview"]');
  await cardPreview.waitFor({ timeout: 20000 });
  const cardTitleValue = await host.getByPlaceholder("مثال: نحميا يسمع الخبر").inputValue();
  check(
    ((await cardPreview.locator(".held-card__front h2").textContent()) ?? "").trim() === cardTitleValue.trim(),
    "the card editor previews the card with the player's own card component",
    cardTitleValue
  );
  const categorySelect = host.locator("select.studio-input").filter({ has: host.locator("option", { hasText: "اختر الفئة" }) });
  const categoryOptions = await categorySelect.locator("option").evaluateAll(nodes =>
    nodes.filter(node => node.value).map(node => ({ value: node.value, label: (node.textContent || "").trim() }))
  );
  const currentCategory = await categorySelect.inputValue();
  const otherCategory = categoryOptions.find(option => option.value !== currentCategory);
  if (otherCategory) {
    await categorySelect.selectOption(otherCategory.value);
    const badge = ((await cardPreview.locator(".card-category-badge").textContent()) ?? "").trim();
    check(badge === otherCategory.label, "the preview follows the category being chosen", `${badge} / ${otherCategory.label}`);
  }
  await host.locator('[data-testid="card-preview-deal"]').click();
  const previewDeal = await host.evaluate(async () => {
    const card = () => document.querySelector('[data-testid="card-player-preview"] [data-testid="held-card"]');
    const dealing = card()?.classList.contains("is-dealing") && card()?.getAttribute("data-ready") === "false";
    await new Promise(resolve => setTimeout(resolve, 1400));
    return { dealing, readyAfter: card()?.getAttribute("data-ready") };
  });
  check(
    previewDeal.dealing && previewDeal.readyAfter === "true",
    "the preview replays the player's deal: face down first, then turned over",
    JSON.stringify(previewDeal)
  );
  await shot(host, "18-card-player-preview.png");
  await host.getByRole("button", { name: "إلغاء", exact: true }).click();

  // ---- Admin Studio: duplicate a whole story as a new draft -------------
  log("content: duplicating the story");
  const counts = async storyId =>
    (
      await sql(
        `select (select count(*)::int from public.story_stages where story_id = $1) as stages,
                (select count(*)::int from public.cards where story_id = $1) as cards,
                (select count(*)::int from public.stage_puzzle_configs c join public.story_stages s on s.id = c.stage_id where s.story_id = $1) as configs,
                (select count(*)::int from public.puzzle_pieces p join public.story_stages s on s.id = p.stage_id where s.story_id = $1 and p.retired_at is null) as pieces,
                (select count(*)::int from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id where s.story_id = $1) as limits`,
        [storyId]
      )
    )[0];
  const [originalStory] = await sql("select id, status, version from public.stories where title = $1", ["رحلة النور"]);
  const originalCounts = await counts(originalStory.id);
  host.once("dialog", dialog => dialog.accept());
  await host.locator('[data-testid="duplicate-story"]').click();
  const [storyCopy] = await waitFor(
    async () => {
      const rows = await sql("select id, status, version, cover_image_path from public.stories where title = $1", ["رحلة النور (نسخة)"]);
      return rows.length ? rows : null;
    },
    { label: "the story copy to reach the database" }
  );
  const copyCounts = await counts(storyCopy.id);
  check(
    storyCopy.status === "draft" && storyCopy.version === 1 && JSON.stringify(copyCounts) === JSON.stringify(originalCounts) && originalCounts.stages > 0 && originalCounts.cards > 0,
    "duplicating a story copies its stages, cards, puzzle and limits into a new draft",
    `${JSON.stringify(originalCounts)} → ${JSON.stringify(copyCounts)}`
  );
  const [originalAfter] = await sql("select status, version from public.stories where id = $1", [originalStory.id]);
  check(
    originalAfter.status === originalStory.status && originalAfter.version === originalStory.version && JSON.stringify(await counts(originalStory.id)) === JSON.stringify(originalCounts),
    "the original story is untouched by the copy"
  );

  log("host: creating a two-team room");
  await host.goto(url("/workspace/rooms"), { waitUntil: "domcontentloaded" });
  await host.getByRole("heading", { name: "غرف اللعب واللوبي" }).waitFor({ timeout: 30000 });
  await auditResponsive(host, "host room management");
  await host.getByRole("button", { name: /غرفة جديدة/ }).click();
  await auditResponsive(host, "room creation form");
  await host.getByLabel("اسم الغرفة").fill("جلسة القبول الآلي");
  const storySelect = host.getByLabel("القصة");
  const storyValue = await storySelect.locator("option").nth(1).getAttribute("value");
  if (!storyValue) throw new Error("no published story is available to the room studio");
  await storySelect.selectOption(storyValue);
  // A second chapter, so the shared deck really mixes stages: two cards of a
  // later chapter, without category limits (its picture is cut into two).
  const laterStage = await sql(
    `insert into public.story_stages (story_id, stage_number, title, image_path)
     select $1, 2, 'البوابات', image_path from public.story_stages where story_id = $1 and stage_number = 1
     returning id`,
    [Number(storyValue)]
  );
  await sql(
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     values ($1, $2, 'باب السمك', 'رُمّم باب السمك.', 2), ($1, $2, 'باب الوادي', 'أُقيم باب الوادي.', 2)`,
    [Number(storyValue), laterStage[0].id]
  );
  const LATER_CARDS = ["باب السمك", "باب الوادي"];
  // Story missions: give the played story a briefing, chapter objectives,
  // discoveries and an ending, exactly as an admin would in the studio.
  await sql(
    `update public.stories set mission_brief = $2, final_objective = $3, conclusion_text = $4, learning_summary = $5 where id = $1`,
    [Number(storyValue), MISSION_BRIEF, "اجمعوا صورة النور كاملة", STORY_CONCLUSION, "التعاون يكشف الصورة كلها"]
  );
  await sql(
    `update public.story_stages set chapter_intro = 'يبدأ الفصل ' || stage_number, objective = $2,
            discovery_title = 'اكتشاف الفصل ' || stage_number, discovery_text = $3
      where story_id = $1`,
    [Number(storyValue), CHAPTER_OBJECTIVE, "وجدتم قطعة من الحكاية"]
  );
  await host.getByLabel("عدد الفرق").fill("2");
  await host.getByLabel("لاعبون لكل فريق").fill("4");
  await host.getByRole("button", { name: /إنشاء الغرفة/ }).click();
  const code = await waitFor(
    async () => {
      const text = await host.locator(".room-share strong").first().textContent().catch(() => null);
      return text ? text.trim() : null;
    },
    { label: "the created room code" }
  );
  log(`room ${code}`);
  await shot(host, "20-room-form.png");

  // The deck mixes every stage and the player is not told a card's stage, so
  // the scenario looks it up (test-only SQL) to play like a player who knows
  // the story: place a card of the team's current stage, return any other.
  const fitsStage = async claim => {
    const rows = await sql(
      `select c.stage_id = p.stage_id and not c.is_distractor as fits
         from public.card_claims cc
         join public.cards c on c.id = cc.card_id
         join public.team_stage_progress p
           on p.session_id = cc.session_id and p.team_id = cc.team_id and p.status = 'playing'
         join public.game_sessions s on s.id = cc.session_id
         join public.game_rooms r on r.id = s.room_id
        where r.code = $1 and cc.status = 'claimed' and c.title = $2
        limit 1`,
      [code, claim.title]
    );
    return rows[0]?.fits === true;
  };
  const shouldPlace = async board => {
    const counter = board.counters.find(item => item.name === board.claim.category);
    return !(counter && counter.accepted >= counter.required) && (await fitsStage(board.claim));
  };

  // ---- Players: host joins the lobby, two guests join and ready up ---------
  const joinRoom = async (page, displayName, beforeJoin) => {
    await page.goto(url(`/join/${code}`), { waitUntil: "domcontentloaded" });
    if (displayName === "Host Captain") {
      await auditResponsive(page, "room join form");
      await shot(page, "19-join-form.png");
    }
    await page.getByPlaceholder("اكتب اسمك هنا").fill(displayName);
    if (beforeJoin) await beforeJoin(page);
    const joinResponse = page.waitForResponse(
      response => response.url().includes("/api/trpc/rooms.join") && response.ok(),
      { timeout: 30000 }
    );
    await page.getByRole("button", { name: /دخول اللوبي/ }).click();
    const joinedPayload = await (await joinResponse).json();
    const playerId = findPlayerId(joinedPayload);
    if (!playerId) throw new Error(`${displayName} joined without a stable player ID`);

    const readiness = {
      playerId,
      initialState: null,
      finalState: null,
      transitionObserved: false,
      initialAt: null,
      finalAt: null,
      httpRequest: false,
      httpResponse: false,
      httpStatus: null,
      webSocket: false,
      authoritativePlayerId: null,
    };
    const onRequest = request => {
      if (request.url().includes("/api/trpc/rooms.ready")) readiness.httpRequest = true;
    };
    const onResponse = response => {
      if (!response.url().includes("/api/trpc/rooms.ready")) return;
      readiness.httpResponse = response.ok();
      readiness.httpStatus = response.status();
    };
    const onWebSocket = socket => {
      socket.on("framereceived", frame => {
        try {
          const payload = JSON.parse(String(frame));
          if (payload?.type === "hello" && payload.you?.playerId === playerId) {
            readiness.authoritativePlayerId = playerId;
          }
          const player = payload?.presence?.find?.(entry => entry.playerId === playerId);
          if (player) {
            readiness.authoritativePlayerId = playerId;
            readiness.finalState = player.ready ? "ready" : "not-ready";
            if (readiness.initialState === null) readiness.initialState = readiness.finalState;
          }
        } catch {
          // Ignore non-JSON frames; the rendered lobby is checked below.
        }
      });
      socket.on("framesent", frame => {
        try {
          const payload = JSON.parse(String(frame));
          if (payload?.type === "ready") readiness.webSocket = true;
        } catch {
          // Ignore non-JSON frames; the authoritative lobby state is checked below.
        }
      });
    };
    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("websocket", onWebSocket);

    try {
      const initial = await waitFor(
        async () => {
          const player = await readReadyPlayer(page, displayName);
          return player.found ? player : null;
        },
        { label: `${displayName} initial authoritative lobby state`, timeout: 30000 }
      );
      readiness.initialState = initial.ready ? "ready" : "not-ready";
      readiness.initialAt = new Date().toISOString();

      if (initial.ready) {
        readiness.finalState = "ready";
        log(`[readiness] ${JSON.stringify({ ...readiness, result: "PASS", reason: "already-ready" })}`);
        return;
      }

      await page.getByRole("button", { name: /أنا مستعد/ }).click();
      await waitFor(
        async () => {
          const player = await readReadyPlayer(page, displayName);
          if (!player.found || !player.ready) return null;
          readiness.finalState = "ready";
          readiness.finalAt = new Date().toISOString();
          readiness.transitionObserved = readiness.initialState === "not-ready";
          return { readiness, player };
        },
        { label: `${displayName} readiness via HTTP/WebSocket and authoritative lobby state`, timeout: 30000 }
      );
      const transportObserved = readiness.httpResponse || readiness.webSocket;
      log(
        `[readiness] ${JSON.stringify({
          ...readiness,
          transportObserved,
          result: "PASS",
          ...(transportObserved ? {} : { warning: "transport instrumentation did not capture the readiness event" }),
        })}`
      );
    } catch (error) {
      const player = await readReadyPlayer(page, displayName).catch(() => ({ found: false, ready: false }));
      throw new Error(
        `${error.message}; player=${displayName}; readiness=${JSON.stringify(readiness)}; lobby=${JSON.stringify(player)}; pageErrors=${JSON.stringify(errors.slice(-5))}`
      );
    } finally {
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("websocket", onWebSocket);
    }
  };

  log("players: host joins the lobby");
  const hostLobby = await host.context().newPage();
  hostLobby.on("pageerror", error => errors.push(`host-lobby: ${error.message}`));
  await hostLobby.addInitScript(TOAST_RECORDER);
  await joinRoom(hostLobby, "Host Captain");
  await auditResponsive(hostLobby, "room lobby");

  log("players: guest one joins");
  const guestOne = await openPage(browser, "guest-one", errors);
  await joinRoom(guestOne, "Teal Player", async page => {
    // Choose a crown on the join screen's character editor.
    await page.getByRole("tab", { name: "الشعر والقبعة" }).click();
    await page.getByRole("radio", { name: "الشعر والقبعة — خيار 6" }).click();
  });
  await shot(guestOne, "22-guest-lobby.png");
  const joinedAvatar = await waitFor(
    async () => {
      const rows = await sql("select avatar_key from public.room_players where display_name = $1 order by id desc limit 1", ["Teal Player"]);
      return rows[0]?.avatar_key ?? null;
    },
    { label: "the avatar chosen on the join screen", timeout: 15000 }
  );
  check(/^v1\.\d{3}5\d{2}$/.test(joinedAvatar), "the avatar chosen on the join screen is stored (crown headwear)", joinedAvatar);

  log("players: guest one changes their character in the lobby");
  await guestOne.getByRole("button", { name: /تغيير الشخصية/ }).click();
  await guestOne.getByRole("tab", { name: "إضافات" }).click();
  // The starting look is random: choose glasses (option 3, digit 2), or the
  // star (option 4, digit 3) when it already wears glasses, so the key changes.
  const extraDigit = joinedAvatar.endsWith("2") ? "3" : "2";
  await guestOne.getByRole("radio", { name: `إضافات — خيار ${Number(extraDigit) + 1}` }).click();
  await shot(guestOne, "22-avatar-dialog.png");
  {
    // On a small phone the dialog stays on screen and scrolls, so Save is
    // reachable, and its close button is a full touch target at the end side.
    const viewport = guestOne.viewportSize();
    await guestOne.setViewportSize({ width: 320, height: 568 });
    const dialog = guestOne.getByRole("dialog");
    const save = guestOne.getByRole("button", { name: /حفظ الشخصية/ });
    // Dynamic viewport units (dvh) follow a resize a frame or two later:
    // measure once the layout has settled, as auditResponsive does.
    const measure = () => dialog.evaluate(async (node, saveText) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = node.getBoundingClientRect();
      const saveButton = [...node.querySelectorAll("button")].find(button => button.textContent?.includes(saveText));
      const saveBox = saveButton?.getBoundingClientRect();
      const close = node.querySelector("[data-slot=dialog-close]")?.getBoundingClientRect();
      return {
        inside: box.top >= -1 && box.bottom <= innerHeight + 1 && box.left >= -1 && box.right <= innerWidth + 1,
        saveVisible: Boolean(saveBox && saveBox.top >= box.top - 1 && saveBox.bottom <= Math.min(box.bottom, innerHeight) + 1),
        closeSize: close ? [Math.round(close.width), Math.round(close.height)] : null,
        // RTL: the end side is the left.
        closeAtEnd: close ? close.left < box.left + box.width / 2 : false,
        detail: `${Math.round(box.top)}..${Math.round(box.bottom)} in ${innerHeight}`,
      };
    }, "حفظ الشخصية");
    let fit = await measure();
    for (let attempt = 0; attempt < 20 && !fit.inside; attempt += 1) {
      await guestOne.waitForTimeout(100);
      fit = await measure();
    }
    await save.scrollIntoViewIfNeeded();
    fit = await measure();
    check(fit.inside && fit.saveVisible, "the avatar dialog fits a 320x568 phone and Save scrolls into view", JSON.stringify(fit));
    check(
      Boolean(fit.closeSize && fit.closeSize[0] >= 40 && fit.closeSize[1] >= 40 && fit.closeAtEnd),
      "the dialog close button is a 40px target on the inline-end (RTL left) side",
      JSON.stringify(fit.closeSize)
    );
    if (viewport) await guestOne.setViewportSize(viewport);
  }
  await guestOne.getByRole("button", { name: /حفظ الشخصية/ }).click();
  const changedAvatar = await waitFor(
    async () => {
      const rows = await sql("select avatar_key from public.room_players where display_name = $1 order by id desc limit 1", ["Teal Player"]);
      const key = rows[0]?.avatar_key ?? null;
      return key && key !== joinedAvatar ? key : null;
    },
    { label: "the avatar changed in the lobby", timeout: 15000 }
  );
  check(
    changedAvatar === `${joinedAvatar.slice(0, -1)}${extraDigit}`,
    "changing the character in the lobby saves the new extra and keeps the crown",
    `${joinedAvatar} -> ${changedAvatar}`
  );

  log("players: guest two joins");
  const guestTwo = await openPage(browser, "guest-two", errors);
  await joinRoom(guestTwo, "Gold Mate");
  await shot(hostLobby, "21-host-lobby.png");

  // ---- Host removes a player from the lobby --------------------------------
  log("room controls: a fourth player joins and the host removes them");
  const intruder = await openPage(browser, "removed-player", errors);
  await intruder.goto(url(`/join/${code}`), { waitUntil: "domcontentloaded" });
  await intruder.locator(".join-cover").waitFor({ timeout: 20000 });
  check(
    (await intruder.locator(".join-cover").getAttribute("src")) === coverUrl,
    "the player's join card shows the story cover"
  );
  await intruder.getByPlaceholder("اكتب اسمك هنا").fill("Leaving Soon");
  await intruder.getByRole("button", { name: /دخول اللوبي/ }).click();
  await intruder.locator(".join-lobby").waitFor({ timeout: 30000 });
  await host.locator(".room-list-item", { hasText: code }).click();
  const removeButton = host.getByRole("button", { name: "إخراج Leaving Soon" });
  await removeButton.waitFor({ timeout: 20000 });
  check(
    (await host.getByRole("button", { name: "إخراج Host Captain" }).count()) === 0,
    "the host's own lobby entry has no remove button"
  );
  await removeButton.click();
  await host.getByRole("alertdialog").waitFor();
  await shot(host, "21-remove-player-confirm.png");
  await host.getByRole("alertdialog").getByRole("button", { name: /^إخراج$/ }).click();
  await intruder.locator(".room-removed").waitFor({ timeout: 20000 });
  await shot(intruder, "21-removed-player.png");
  const removedRows = await sql(
    "select p.status, (select count(*) from public.audit_events a where a.action = 'room.player_removed' and a.metadata->>'playerId' = p.id::text) as audits from public.room_players p where p.display_name = $1",
    ["Leaving Soon"]
  );
  check(removedRows[0]?.status === "removed", "the removed player is stored as removed", removedRows[0]?.status);
  check(Number(removedRows[0]?.audits) === 1, "removing a player writes one audit event", removedRows[0]?.audits);
  // The rejoin below is meant to be refused (HTTP 403), which the browser and
  // the API client log as console errors. Run it in a fresh context that
  // carries the same guest session but is not wired to the page-error
  // collector, and assert the refusal explicitly instead.
  const intruderState = await intruder.context().storageState();
  await intruder.context().close();
  const rejoinContext = await browser.newContext({ storageState: intruderState, isMobile: true, hasTouch: true });
  const rejoin = await rejoinContext.newPage();
  await rejoin.goto(url(`/join/${code}`), { waitUntil: "domcontentloaded" });
  await rejoin.getByPlaceholder("اكتب اسمك هنا").fill("Leaving Soon");
  const refusal = rejoin.waitForResponse(response => response.url().includes("/api/trpc/rooms.join"), { timeout: 30000 });
  await rejoin.getByRole("button", { name: /دخول اللوبي/ }).click();
  const refusedStatus = (await refusal).status();
  await rejoin.locator(".room-removed").waitFor({ timeout: 20000 });
  check(refusedStatus === 403, "a removed player's rejoin is refused by the server (403)", String(refusedStatus));
  check(
    (await sql("select count(*) as n from public.room_players where display_name = $1", ["Leaving Soon"]))[0]?.n == 1,
    "the refused rejoin does not create a new player"
  );
  await rejoinContext.close();

  // ---- Host starts the countdown from the studio --------------------------
  log("host: starting the session");
  await host.locator(".room-list-item", { hasText: code }).click();
  await host.getByRole("button", { name: /بدء الجلسة/ }).click();

  const players = [
    ["host", hostLobby],
    ["guest-one", guestOne],
    ["guest-two", guestTwo],
  ];
  for (const [label, page] of players) {
    await page.waitForURL(/\/play\//, { timeout: 45000 }).catch(() => {
      throw new Error(`${label} did not reach the game board after the countdown`);
    });
    await page.locator(".game-main-card").waitFor({ timeout: 30000 });
  }
  log(`all three players are on the board (room ${code})`);
  const mission = hostLobby.getByTestId("story-moment-mission");
  await mission.waitFor({ timeout: 15000 });
  check((await mission.textContent())?.includes(MISSION_BRIEF), "the story mission briefing opens when the game starts");
  await shot(hostLobby, "23-story-mission.png");
  await mission.locator(".button-gold").click();
  const chapter = hostLobby.getByTestId("story-moment-chapter");
  await chapter.waitFor({ timeout: 10000 });
  check((await chapter.textContent())?.includes(CHAPTER_OBJECTIVE), "the chapter introduction follows with its objective");
  await chapter.locator(".button-gold").click();
  check(
    (await hostLobby.getByTestId("stage-objective").textContent())?.includes(CHAPTER_OBJECTIVE),
    "the chapter objective stays on the board heading"
  );
  await hostLobby.reload({ waitUntil: "domcontentloaded" });
  await hostLobby.locator(".game-main-card").waitFor({ timeout: 30000 });
  await hostLobby.waitForTimeout(1000);
  check(
    !(await hostLobby.locator('[data-testid^="story-moment-"]').isVisible().catch(() => false)),
    "a story moment already seen does not reopen after a reload"
  );
  // The host plays in their own room. Leaving the game (a relaunched app opens
  // on the home page; a shared link opens the lobby) must lead back to the
  // same seat, although the room no longer accepts new players.
  log("rejoin: the playing host leaves the board and comes back");
  const boardUrl = hostLobby.url();
  await hostLobby.goto(url(`/join/${code}`), { waitUntil: "domcontentloaded" });
  await hostLobby.waitForURL(url => url.toString() === boardUrl, { timeout: 30000 }).catch(() => {
    throw new Error("the room link did not return the playing host to their seat");
  });
  await hostLobby.locator(".game-main-card").waitFor({ timeout: 30000 });
  check(true, "the room link returns a player to their seat in a running game");
  await hostLobby.goto(url("/"), { waitUntil: "domcontentloaded" });
  const resumeBar = hostLobby.getByTestId("seat-resume");
  await resumeBar.waitFor({ timeout: 30000 });
  check((await resumeBar.textContent())?.includes(code), "the home page offers the way back to the game in progress");
  await shot(hostLobby, "23-seat-resume.png");
  await auditResponsive(hostLobby, "back to your game bar");
  await resumeBar.getByTestId("seat-resume-go").click();
  await hostLobby.waitForURL(url => url.toString() === boardUrl, { timeout: 30000 });
  await hostLobby.locator(".game-main-card").waitFor({ timeout: 30000 });
  check(true, "the back-to-your-game bar returns the player to the same seat");

  await shot(guestOne, "23-guest-board.png");
  await auditResponsive(hostLobby, "game board");

  // ---- The physical deck ---------------------------------------------------
  const deckBefore = await hostLobby.evaluate(() => {
    const stack = document.querySelector(".card-deck");
    return {
      count: Number(document.querySelector('[data-testid="deck-count"]')?.textContent ?? -1),
      layers: document.querySelectorAll(".card-deck__layer").length,
      teamColour: stack ? getComputedStyle(stack).getPropertyValue("--deck-team").trim() : "",
      sounds: [...window.__elioraSoundLog],
    };
  });
  check(
    deckBefore.count > 0 && deckBefore.layers > 0 && deckBefore.teamColour !== "",
    "the deck is a stack in the team's colour sized by the cards really left",
    JSON.stringify(deckBefore)
  );

  // The deck and its draw button: one connected unit, side by side, both on
  // screen without scrolling on phones, mirrored between Arabic and English.
  const measureDeck = page =>
    page.evaluate(async () => {
      // The page scrolls smoothly; measure from the very top, instantly.
      window.scrollTo({ top: 0, behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height };
      };
      const tabbar = document.querySelector(".game-tabbar");
      const tabTop = tabbar && getComputedStyle(tabbar).display !== "none" ? tabbar.getBoundingClientRect().top : innerHeight;
      return { dir: document.documentElement.dir, width: document.documentElement.clientWidth, tabTop, deck: box(".card-deck"), stack: box(".card-deck__table"), button: box(".card-deck__draw") };
    });
  const deckViewport = hostLobby.viewportSize();
  const deckProblems = [];
  for (const language of ["ar", "en"]) {
    if (language === "en") {
      await hostLobby.getByTestId("language-toggle").tap();
      await hostLobby.waitForFunction(() => document.documentElement.dir === "ltr");
    }
    for (const [width, height] of [[320, 568], [360, 800], [412, 915], [1366, 768]]) {
      await hostLobby.setViewportSize({ width, height });
      const m = await measureDeck(hostLobby);
      const where = `${language} ${width}x${height}`;
      const onScreen = rect => rect.top >= 0 && rect.bottom <= m.tabTop && rect.left >= 0 && rect.right <= m.width;
      if (!onScreen(m.stack) || !onScreen(m.button)) deckProblems.push(`${where}: not both visible without scrolling ${JSON.stringify(m)}`);
      const buttonMiddle = (m.button.top + m.button.bottom) / 2;
      if (buttonMiddle < m.stack.top || buttonMiddle > m.stack.bottom) deckProblems.push(`${where}: button not beside the deck`);
      if (m.stack.left < m.deck.left - 1 || m.button.right > m.deck.right + 1) deckProblems.push(`${where}: not one connected unit`);
      const buttonFollowsDeck = m.dir === "rtl" ? m.button.right <= m.stack.left + 1 : m.button.left >= m.stack.right - 1;
      if (!buttonFollowsDeck) deckProblems.push(`${where}: wrong side for ${m.dir}`);
      if (m.button.height < 48) deckProblems.push(`${where}: draw button only ${m.button.height}px tall`);
    }
  }
  check(deckProblems.length === 0, "the draw button sits beside the deck, on screen without scrolling, in Arabic and English", deckProblems.join(" | "));
  if (deckViewport) await hostLobby.setViewportSize(deckViewport);
  await shot(hostLobby, "23-deck-english.png");
  await hostLobby.getByTestId("language-toggle").tap();
  await hostLobby.waitForFunction(() => document.documentElement.dir === "rtl");
  // The host console in another tab of the same browser follows both switches.
  check(
    await host
      .getByText("قائد اللعبة", { exact: true })
      .first()
      .waitFor({ timeout: 10000 })
      .then(() => true)
      .catch(() => false),
    "a language switched back in one tab repaints the other tabs in that language"
  );

  // A deliberate deal: one request for a double tap, the card lands face down
  // and turns over, and its actions wait until it is face up.
  await dismissStoryMoments(hostLobby);
  await hostLobby.evaluate(() => {
    window.__dealLog = [];
    const started = performance.now();
    const record = () => {
      const card = document.querySelector('[data-testid="held-card"]');
      if (!card) return;
      const button = card.querySelector(".claimed-card__actions button");
      window.__dealLog.push({ at: Math.round(performance.now() - started), ready: card.dataset.ready, dealing: card.classList.contains("is-dealing"), disabled: button ? button.disabled : null });
    };
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-ready", "disabled", "class"] });
  });
  let drawRequests = 0;
  const countDraws = request => {
    if (request.url().includes("game.drawCard")) drawRequests += 1;
  };
  hostLobby.on("request", countDraws);
  await hostLobby.evaluate(() => {
    const button = document.querySelector(".card-deck__draw");
    button.click();
    button.click();
    document.querySelector(".card-deck__table").click();
  });
  await waitFor(async () => ((await readBoard(hostLobby)).claim ? true : null), { label: "the dealt card", timeout: 20000 });
  await hostLobby.waitForFunction(() => document.querySelector('[data-testid="held-card"]')?.dataset.ready === "true", null, { timeout: 5000 });
  hostLobby.off("request", countDraws);
  const deal = await hostLobby.evaluate(() => ({ log: window.__dealLog, sounds: [...window.__elioraSoundLog] }));
  const firstSeen = deal.log[0];
  const readyAt = deal.log.find(entry => entry.ready === "true");
  check(drawRequests === 1, "a double tap on the deck draws exactly one card", String(drawRequests));
  check(
    Boolean(firstSeen && firstSeen.dealing && firstSeen.ready === "false" && firstSeen.disabled === true),
    "a dealt card arrives face down with its actions disabled",
    JSON.stringify(deal.log.slice(0, 3))
  );
  check(
    Boolean(readyAt && readyAt.at - firstSeen.at >= 900 && deal.log.at(-1).disabled === false),
    "the card's actions unlock only once it has turned face up",
    JSON.stringify({ first: firstSeen, ready: readyAt, last: deal.log.at(-1) })
  );
  // Phones: the drawn card opens as a popup over the board; the picture and
  // the card share the first screen, and the card can be tucked away.
  {
    const viewport = hostLobby.viewportSize();
    await hostLobby.setViewportSize({ width: 360, height: 800 });
    // Entering the phone layout starts the popup's rise animation (0.3 s).
    await hostLobby.waitForTimeout(500);
    const popup = await hostLobby.evaluate(async () => {
      window.scrollTo({ top: 0, behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = selector => {
        const node = document.querySelector(selector);
        if (!node || getComputedStyle(node).display === "none") return null;
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height };
      };
      const tabbar = document.querySelector(".game-tabbar");
      return {
        board: rect(".stage-art.puzzle-board"),
        deck: rect(".card-deck"),
        card: rect('[data-testid="card-popup"] .held-card'),
        place: rect('[data-testid="card-popup"] .claimed-card__actions button'),
        fixed: getComputedStyle(document.querySelector('[data-testid="card-popup"]')).position,
        tabTop: tabbar ? tabbar.getBoundingClientRect().top : innerHeight,
        width: document.documentElement.clientWidth,
        innerHeight,
      };
    });
    await shot(hostLobby, "23-card-popup-phone.png");
    const inView = box => Boolean(box) && box.top >= 0 && box.bottom <= popup.tabTop + 1 && box.left >= 0 && box.right <= popup.width + 1;
    check(
      popup.fixed === "fixed" && inView(popup.card) && inView(popup.place) && Boolean(popup.board) && popup.board.top >= 0 && popup.board.top < popup.card.top,
      "phone: the drawn card opens as a popup, with the picture above it on the same screen",
      JSON.stringify(popup)
    );
    await hostLobby.getByTestId("card-popup-toggle").click();
    const tucked = await hostLobby.evaluate(() => ({
      cardHidden: getComputedStyle(document.querySelector('[data-testid="held-card"]')).display === "none",
      pill: (document.querySelector('[data-testid="card-popup-toggle"]')?.textContent || "").trim(),
    }));
    await shot(hostLobby, "23-card-popup-tucked-phone.png");
    check(tucked.cardHidden && tucked.pill.length > 0, "phone: the card can be tucked away to see the picture", JSON.stringify(tucked));
    // Before the popup, the picture and the deck share the first screen.
    const firstScreen = await hostLobby.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const tabbar = document.querySelector(".game-tabbar");
      return { board: box(".stage-art.puzzle-board").top, deck: box(".card-deck").bottom, tabTop: tabbar ? tabbar.getBoundingClientRect().top : innerHeight };
    });
    check(
      firstScreen.board >= 0 && firstScreen.deck <= firstScreen.tabTop,
      "phone: the picture and the deck are both on the first screen",
      JSON.stringify(firstScreen)
    );
    await hostLobby.getByTestId("card-popup-toggle").click();
    if (viewport) await hostLobby.setViewportSize(viewport);
  }
  const drawSound = deal.sounds.lastIndexOf("draw");
  check(drawSound >= 0 && deal.sounds.indexOf("flip", drawSound) > drawSound, "the deal plays the draw, then the flip", JSON.stringify(deal.sounds));
  const recordings = await hostLobby.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(entry => entry.name.includes("/sounds/") && entry.name.endsWith(".mp3"))
      .map(entry => ({ name: entry.name.split("/").pop(), status: entry.responseStatus }))
  );
  check(
    recordings.length >= 11 && recordings.every(entry => !entry.status || entry.status === 200),
    "the recorded sounds load from the app",
    JSON.stringify(recordings)
  );
  const held = await hostLobby.evaluate(() => ({
    count: Number(document.querySelector('[data-testid="deck-count"]')?.textContent ?? -1),
    flipping: Boolean(document.querySelector(".held-card .held-card__inner")),
    back: Boolean(document.querySelector(".held-card .held-card__back.card-back")),
    sounds: [...window.__elioraSoundLog],
  }));
  check(held.flipping && held.back, "the drawn card arrives face down and turns over in the team's hand", JSON.stringify(held));
  check(held.count === deckBefore.count - 1, "the deck shrinks by exactly the drawn card", `${deckBefore.count} -> ${held.count}`);
  check(held.sounds.includes("draw"), "drawing plays the draw sound", JSON.stringify(held.sounds));
  await auditResponsive(hostLobby, "question/answer card and puzzle image");
  await shot(hostLobby, "23-drawn-card.png");

  // Independent player cards: a teammate sees only that the host is holding
  // a card, never the card itself, and draws their own at the same time.
  const holdingNote = await waitFor(
    async () => {
      const text = (await guestTwo.locator('[data-testid="teammates-holding"]').textContent().catch(() => "")) ?? "";
      return text.includes("Host Captain") ? text : null;
    },
    { label: "the teammate to see that the host is holding a card", timeout: 15000 }
  );
  check(holdingNote.includes("Host Captain"), "a teammate sees who is holding a card", holdingNote);
  const hostCardTitle = (await hostLobby.locator(".held-card h2").textContent())?.trim() ?? "";
  check(
    (await guestTwo.locator(".held-card").count()) === 0 && !(await guestTwo.locator("body").innerText()).includes(hostCardTitle),
    "a teammate never sees the host's card or its question",
    hostCardTitle
  );
  await drawCard(guestTwo);
  const guestCardTitle = (await guestTwo.locator(".held-card h2").textContent())?.trim() ?? "";
  check(
    guestCardTitle !== "" && guestCardTitle !== hostCardTitle && (await hostLobby.locator(".held-card").count()) === 1,
    "teammates hold their own cards side by side",
    `${hostCardTitle} | ${guestCardTitle}`
  );
  await guestTwo.waitForTimeout(1500); // let the card finish turning over
  await shot(guestTwo, "23-teammates-own-cards.png");
  await returnCard(guestTwo);
  await returnCard(hostLobby);
  const afterReturn = await hostLobby.evaluate(() => ({
    count: Number(document.querySelector('[data-testid="deck-count"]')?.textContent ?? -1),
    sounds: [...window.__elioraSoundLog],
  }));
  check(afterReturn.count === deckBefore.count, "a returned card goes back into the deck", `${deckBefore.count} -> ${afterReturn.count}`);
  check(afterReturn.sounds.includes("return"), "returning a card plays its sound", JSON.stringify(afterReturn.sounds));

  // Team activity: the draw and the return appear in the team's own feed,
  // in the player's own words; the other team's feed stays empty.
  const feed = await waitFor(
    async () => {
      const kinds = await hostLobby.locator('[data-testid="team-activity"] li').evaluateAll(nodes => nodes.map(node => node.dataset.kind));
      return kinds.includes("returned") && kinds.includes("draw") ? kinds : null;
    },
    { label: "the team activity feed to show the draw and the return", timeout: 15000 }
  );
  check(feed[0] === "returned", "the team activity feed lists the newest move first", JSON.stringify(feed));
  check(
    (await hostLobby.locator('[data-testid="team-activity"] li[data-kind="draw"]').filter({ hasText: "سحبتَ كارتًا" }).count()) > 0 &&
      (await hostLobby.locator('[data-testid="team-activity"] li[data-kind="draw"]').filter({ hasText: "Gold Mate" }).count()) > 0,
    "the player's own moves are written in the second person"
  );
  const teammateFeed = await waitFor(
    async () => {
      const text = (await guestTwo.locator('[data-testid="team-activity"]').textContent()) ?? "";
      return text.includes("Host Captain") ? text : null;
    },
    { label: "a teammate to see the host's moves by name", timeout: 15000 }
  );
  check(teammateFeed.includes("Host Captain"), "teammates see each other's moves by name in the activity feed");
  const tealFeed = await guestOne.locator('[data-testid="team-activity"] li').count();
  check(tealFeed === 0, "another team's moves never appear in a team's activity feed", String(tealFeed));
  await shot(hostLobby, "23-team-activity.png");

  // Sound settings: muting stops every cue and survives a reload.
  await hostLobby.getByRole("button", { name: "إعدادات الصوت" }).tap();
  await hostLobby.getByLabel("تشغيل أصوات اللعبة").uncheck();
  await shot(hostLobby, "23-sound-settings.png");
  await hostLobby.reload();
  await hostLobby.locator(".game-main-card").waitFor({ timeout: 30000 });
  await hostLobby.getByRole("button", { name: "إعدادات الصوت" }).tap();
  check(!(await hostLobby.getByLabel("تشغيل أصوات اللعبة").isChecked()), "muting the game is remembered after a reload");
  await drawCard(hostLobby);
  check(
    (await hostLobby.evaluate(() => window.__elioraSoundLog.length)) === 0,
    "a muted game plays no sound",
    JSON.stringify(await hostLobby.evaluate(() => window.__elioraSoundLog))
  );
  await hostLobby.emulateMedia({ reducedMotion: "reduce" });
  const reducedAnimation = await hostLobby.evaluate(
    () => getComputedStyle(document.querySelector(".held-card__inner")).animationName
  );
  check(reducedAnimation === "none", "reduced motion shows the card without the turning animation", reducedAnimation);
  await hostLobby.emulateMedia({ reducedMotion: null });
  await returnCard(hostLobby);
  await hostLobby.getByLabel("تشغيل أصوات اللعبة").check();
  await hostLobby.keyboard.press("Escape");

  // ---- Host pauses and resumes the game, after cross-tab language switches --
  // The game tab and the host console share one browser profile. A language
  // picked in the game tab must repaint the host console (storage event), and
  // the console must still offer a visible, enabled pause control that really
  // changes the room, in both languages and both switch orders.
  const assertHostLanguage = async (language, direction, label) => {
    await waitFor(
      async () =>
        (await host.locator("html").getAttribute("lang")) === language &&
        (await host.locator("html").getAttribute("dir")) === direction,
      { label: `${label}: host document language and direction`, timeout: 10000 }
    );
    const expected = language === "ar" ? "إيقاف مؤقت" : "Pause";
    const text = (await host.locator("body").innerText()).replace(/\s+/g, " ");
    check(text.includes(expected), `${label}: the host console repaints its controls`, expected);
  };
  const pauseFromHost = async ({ language, sequence, missionPending }) => {
    const pauseName = language === "ar" ? /إيقاف مؤقت/ : /Pause/;
    const resumeName = language === "ar" ? /استئناف/ : /Resume/;
    const pause = host.getByRole("button", { name: pauseName });
    await pause.waitFor({ state: "visible", timeout: 10000 });
    const box = await pause.boundingBox();
    const viewport = host.viewportSize();
    check(
      Boolean(box && viewport && box.width > 0 && box.height > 0 && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height),
      `${sequence}: the pause control sits inside the viewport`,
      JSON.stringify({ box, viewport })
    );
    check(await pause.isEnabled(), `${sequence}: the pause control is enabled`);
    log(`room controls: host pauses the session (${sequence})`);
    await pause.click();
    await guestOne.locator(".game-paused-banner").waitFor({ timeout: 20000 });
    check(
      await guestOne.getByRole("button", { name: /سحب كارت/ }).isDisabled(),
      `${sequence}: players cannot draw while the host has paused the game`
    );
    const pausedRoom = await sql("select status from public.game_rooms where code = $1", [code]);
    check(pausedRoom[0]?.status === "paused", `${sequence}: the paused status is stored`, pausedRoom[0]?.status);
    await shot(guestOne, `${sequence}-paused-board.png`);
    await shot(host, `${sequence}-host-controls-paused.png`);
    await host.getByRole("button", { name: resumeName }).click();
    await guestOne.locator(".game-paused-banner").waitFor({ state: "detached", timeout: 20000 });
    const resumedRoom = await sql("select status from public.game_rooms where code = $1", [code]);
    check(resumedRoom[0]?.status === "active", `${sequence}: the active status is restored`, resumedRoom[0]?.status);
    if (missionPending) {
      // This guest has not read the mission yet; it opens again once play resumes.
      await guestOne.getByTestId("story-moment-mission").waitFor({ timeout: 10000 });
      await dismissStoryMoments(guestOne);
    }
    check(
      await guestOne.getByRole("button", { name: /سحب كارت/ }).isEnabled(),
      `${sequence}: drawing is available again after the host resumes`
    );
  };
  const languageToggle = hostLobby.getByTestId("language-toggle");
  await languageToggle.click();
  await assertHostLanguage("en", "ltr", "game tab English");
  await languageToggle.click();
  await assertHostLanguage("ar", "rtl", "game tab back to Arabic");
  await pauseFromHost({ language: "ar", sequence: "23-pause-ar", missionPending: true });
  await languageToggle.click();
  await assertHostLanguage("en", "ltr", "game tab English again");
  await pauseFromHost({ language: "en", sequence: "23-pause-en", missionPending: false });
  await languageToggle.click();
  await assertHostLanguage("ar", "rtl", "Arabic restored");

  // ---- Automatic closure and admin reopening ------------------------------
  // The Durable Object's closure itself is exercised in realtime:verify (real
  // workerd, real timers). Here the database is put in exactly the state that
  // closure writes, to check what players and the admin see, and that the
  // admin's reopen brings everyone back to the game in realtime.
  log("room lifecycle: a closed room and the admin's reopen");
  const progressQuery = `select (select count(*) from public.card_claims)::int as claims,
                                (select count(*) from public.score_ledger)::int as ledger,
                                (select count(*) from public.team_puzzle_discoveries)::int as pieces`;
  const progressBeforeClose = (await sql(progressQuery))[0];
  await sql(
    `update public.game_rooms
        set status = 'closed', closed_reason = 'inactivity', closed_from_status = 'active',
            closed_at = now(), closed_by = null
      where code = $1 and status = 'active'`,
    [code]
  );
  await guestOne.reload({ waitUntil: "domcontentloaded" });
  const playerNotice = guestOne.getByTestId("room-closed-notice");
  await playerNotice.waitFor({ timeout: 20000 });
  check(
    (await playerNotice.getAttribute("data-reason")) === "inactivity" &&
      /١٥ دقيقة/.test(await playerNotice.innerText()),
    "a player sees that the room closed automatically after 15 minutes without activity"
  );
  check((await guestOne.getByTestId("room-reopen").count()) === 0, "players are not offered a reopen action");
  await shot(guestOne, "23b-room-closed-player.png");
  const adminNotice = host.getByTestId("room-closed-notice");
  await adminNotice.waitFor({ timeout: 20000 });
  check(
    (await host.getByTestId("room-status-badge").getAttribute("data-status")) === "closed",
    "the admin console shows the room as closed"
  );
  await shot(host, "23b-room-closed-admin.png");
  await host.getByTestId("room-reopen").click();
  await guestOne.getByTestId("room-closed-notice").waitFor({ state: "detached", timeout: 20000 });
  await dismissStoryMoments(guestOne);
  await guestOne.getByRole("button", { name: /سحب كارت/ }).waitFor({ timeout: 20000 });
  const reopenedRoom = await sql("select status, reopened_by, reopened_at from public.game_rooms where code = $1", [code]);
  check(
    reopenedRoom[0]?.status === "active" && Boolean(reopenedRoom[0]?.reopened_by) && Boolean(reopenedRoom[0]?.reopened_at),
    "the admin's reopen restores the active game and records who reopened it and when",
    JSON.stringify(reopenedRoom[0])
  );
  check(
    JSON.stringify((await sql(progressQuery))[0]) === JSON.stringify(progressBeforeClose),
    "closing and reopening keep every claim, score and discovered piece"
  );
  check(
    await guestOne.getByRole("button", { name: /سحب كارت/ }).isEnabled(),
    "the reopened game is playable again for players, live"
  );

  const hostTeam = (await readBoard(hostLobby)).team;
  check(Boolean(hostTeam), "the board shows the host's team", String(hostTeam));

  // ---- One shared deck for the story; one piece per correct card ----------
  log("shared deck: the first chapter's picture and a card from a later chapter");
  const guides = await hostLobby.locator(".puzzle-board__guide").count();
  check(guides === 3, "the chapter picture is cut into one piece per correct card (3 category targets)", String(guides));
  const livePieces = await sql(
    `select s.stage_number, count(p.id)::int as pieces
       from public.story_stages s
       left join public.puzzle_pieces p on p.stage_id = s.id and p.retired_at is null
      where s.story_id = $1
      group by s.stage_number
      order by s.stage_number`,
    [Number(storyValue)]
  );
  check(
    livePieces.map(row => row.pieces).join(",") === "3,2",
    "every chapter's picture has as many pieces as correct cards",
    JSON.stringify(livePieces)
  );
  // Set the first chapter's cards aside: what is left in the deck is the later chapter.
  const setAside = await sql(
    `update public.cards set active = false
      where story_id = $1 and active
        and stage_id = (select id from public.story_stages where story_id = $1 and stage_number = 1)
      returning id`,
    [Number(storyValue)]
  );
  const laterCard = await drawCard(hostLobby);
  check(
    LATER_CARDS.includes(laterCard.claim.title) && !(await fitsStage(laterCard.claim)),
    "the shared deck deals a card from a later chapter while the team plays the first",
    laterCard.claim.title
  );
  const otherTeamCard = await drawCard(guestOne);
  check(
    LATER_CARDS.includes(otherTeamCard.claim.title) && otherTeamCard.claim.title !== laterCard.claim.title,
    "a card one team holds is never dealt to another team",
    `${laterCard.claim.title} / ${otherTeamCard.claim.title}`
  );
  await shot(hostLobby, "23-later-chapter-card.png");
  // Teal puts its card back and it is set aside too; the host returns its own,
  // which is then the only card Teal can be dealt.
  await returnCard(guestOne);
  await sql(`update public.cards set active = false where story_id = $1 and title = $2`, [
    Number(storyValue),
    otherTeamCard.claim.title,
  ]);
  await returnCard(hostLobby);
  const returnedLater = await drawCard(guestOne);
  check(
    returnedLater.claim.title === laterCard.claim.title,
    "a card returned by one team can then be drawn by another",
    returnedLater.claim.title
  );
  await returnCard(guestOne);
  await sql(`update public.cards set active = true where id in (${setAside.map(row => Number(row.id)).join(",")})`);
  await sql(`update public.cards set active = true where story_id = $1 and title = $2`, [
    Number(storyValue),
    otherTeamCard.claim.title,
  ]);

  // ---- Phase 1: fill the maximum-mode category to its ceiling -------------
  log(`phase 1: filling ${prayer.name_ar} to its maximum on the host team`);
  let fillAttempts = 0;
  let prayerCounter = (await readBoard(hostLobby)).counters.find(counter => counter.name === prayer.name_ar);
  if (!prayerCounter) throw new Error("the category progress panel did not render the PRAYER counter");
  check(
    prayerCounter.required === 1 && prayerCounter.max === 2,
    "the PRAYER counter renders accepted / required / max from the stage limits",
    JSON.stringify({ accepted: prayerCounter.accepted, required: prayerCounter.required, max: prayerCounter.max })
  );

  while (prayerCounter.accepted < prayerCounter.max) {
    if (++fillAttempts > 80) throw new Error("could not fill the PRAYER capacity in 80 draws");
    const drawn = await drawCard(hostLobby);
    if (drawn.claim.category === prayer.name_ar && (await fitsStage(drawn.claim))) await placeCard(hostLobby);
    else await returnCard(hostLobby);
    prayerCounter = (await readBoard(hostLobby)).counters.find(counter => counter.name === prayer.name_ar);
  }
  check(
    prayerCounter.full,
    "the category panel marks PRAYER as FULL once the ceiling is reached",
    prayerCounter.note
  );
  check(
    prayerCounter.accepted === 2 && prayerCounter.required === 1,
    "the maximum-mode stage accepted one card beyond the required target",
    `${prayerCounter.accepted} / ${prayerCounter.required}`
  );
  await shot(hostLobby, "24-category-progress.png");

  // A teammate's correct card shows on the other players' pictures.
  const teammateCues = await waitFor(
    async () => {
      const cues = await guestTwo.evaluate(() => window.__teammateCues ?? []);
      return cues.some(cue => cue.includes("Host Captain")) ? cues : null;
    },
    { label: "the teammate cue on Gold Mate's picture", timeout: 20000 }
  );
  check(
    teammateCues.some(cue => cue.includes("Host Captain") && cue.includes("في مكانه")),
    "a teammate's correct card shows by name on the other players' pictures",
    JSON.stringify(teammateCues)
  );
  check(
    (await hostLobby.evaluate(() => window.__teammateCues ?? [])).every(cue => !cue.includes("Host Captain")),
    "a player's own placement is not announced to them as a teammate's"
  );

  // ---- The puzzle shows the complete uploaded image, aligned -------------
  log("puzzle: checking the board against the uploaded image");
  const verifyBoard = async (page, label) => {
    const board = page.locator(".puzzle-board");
    await board.waitFor({ timeout: 20000 });
    await waitFor(async () => (await board.getAttribute("data-ratio")) ?? null, { label: `${label}: image ratio` });
    const geometry = await board.evaluate(node => {
      const box = node.getBoundingClientRect();
      const images = [...node.querySelectorAll("image")].map(image => image.getAttribute("href"));
      return { width: box.width, height: box.height, ratio: Number(node.getAttribute("data-ratio")), images };
    });
    check(
      Math.abs(geometry.ratio - 900 / 1400) < 0.01 && Math.abs(geometry.width / geometry.height - 900 / 1400) < 0.02,
      `${label}: the board keeps the image's portrait aspect ratio (whole picture, no crop or stretch)`,
      JSON.stringify(geometry)
    );
    check(
      // The hidden picture is the stage's blurred picture (made from the
      // original when it was uploaded); found pieces show the original.
      geometry.images.length > 1 &&
        geometry.images[0] === blurredUrl &&
        geometry.images.slice(1).every(href => href === stageImageUrl),
      `${label}: the hidden layer uses the blurred picture and every found piece the uploaded original`,
      JSON.stringify(geometry.images.slice(0, 3))
    );
    const revealed = await sql(
      `select pp.row_index, pp.column_index from public.team_puzzle_discoveries d
         join public.puzzle_pieces pp on pp.id = d.piece_id
         join public.room_teams t on t.id = d.team_id
        where t.room_id = (select id from public.game_rooms where code = $1) and t.name = $2`,
      [code, hostTeam]
    );
    check(revealed.length > 0, `${label}: the host team has revealed pieces to compare`, String(revealed.length));
    const shotBytes = await board.screenshot();
    const samples = await page.evaluate(
      async ({ png, cells }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        return cells.map(({ row, column }) => {
          // Lower half of the cell: away from the number and the piece's tabs.
          const x = Math.round(((column + 0.5) / 3) * image.width);
          const y = Math.round(((row + 0.72) / 3) * image.height);
          return [...context.getImageData(x, y, 1, 1).data.slice(0, 3)];
        });
      },
      { png: shotBytes.toString("base64"), cells: revealed.map(row => ({ row: row.row_index, column: row.column_index })) }
    );
    const mismatches = revealed
      .map((row, index) => {
        const expected = STAGE_IMAGE_CELLS[row.row_index * 3 + row.column_index];
        const [r, g, b] = [1, 3, 5].map(offset => parseInt(expected.slice(offset, offset + 2), 16));
        const actual = samples[index];
        const distance = Math.hypot(actual[0] - r, actual[1] - g, actual[2] - b);
        return distance > 40 ? `cell ${row.row_index},${row.column_index}: expected ${expected}, saw rgb(${actual})` : null;
      })
      .filter(Boolean);
    check(
      mismatches.length === 0,
      `${label}: every revealed piece shows the matching part of the original image`,
      mismatches.join("; ") || `${revealed.length} pieces`
    );
  };
  await verifyBoard(hostLobby, "puzzle");
  await shot(hostLobby, "24-puzzle-board.png");
  // Desktop: hand, picture and standings in one screen, no scrolling needed.
  for (const size of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    const viewport = hostLobby.viewportSize();
    await hostLobby.setViewportSize(size);
    await hostLobby.evaluate(() => window.scrollTo(0, 0));
    const layout = await hostLobby.evaluate(() => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect() ?? null;
      return {
        board: box(".stage-art.puzzle-board"),
        side: box(".game-side-card"),
        ranking: box(".game-leaderboard-wrap"),
        draw: (() => {
          const button = [...document.querySelectorAll(".game-side-card button")].find(node =>
            (node.textContent || "").includes("سحب كارت")
          );
          if (!button) return null;
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return { top: rect.top, bottom: rect.bottom, height: rect.height, visible: Boolean(hit && button.contains(hit)) };
        })(),
        boardBottom: document.querySelector(".stage-art.puzzle-board")?.getBoundingClientRect().bottom ?? null,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      };
    });
    const inView = rect => Boolean(rect) && rect.top >= 0 && rect.top < layout.innerHeight && rect.width > 0;
    const sideBySide =
      inView(layout.board) && inView(layout.side) && inView(layout.ranking) &&
      layout.ranking.top < layout.board.bottom && layout.side.top < layout.board.bottom;
    check(sideBySide, `desktop ${size.width}x${size.height}: hand, picture and standings share the first screen`, JSON.stringify(layout));
    check(
      Boolean(layout.draw) && layout.draw.visible && layout.draw.height >= 40 && layout.draw.bottom <= layout.innerHeight,
      `desktop ${size.width}x${size.height}: the draw button is visible and unclipped without scrolling`,
      JSON.stringify(layout.draw)
    );
    check(
      layout.boardBottom !== null && layout.boardBottom <= layout.innerHeight,
      `desktop ${size.width}x${size.height}: the whole picture fits on the first screen`,
      `${layout.boardBottom}/${layout.innerHeight}`
    );
    check(layout.scrollWidth <= layout.innerWidth, `desktop ${size.width}x${size.height}: no horizontal scrolling`, `${layout.scrollWidth}/${layout.innerWidth}`);
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await hostLobby.screenshot({ path: path.join(screenshots, `24-puzzle-board-${size.width}.png`) });
    }
    if (viewport) await hostLobby.setViewportSize(viewport);
  }
  await hostLobby.reload({ waitUntil: "domcontentloaded" });
  await verifyBoard(hostLobby, "puzzle after refresh");
  // That guest has not read the mission yet; its dialog would cover the picture.
  await dismissStoryMoments(guestTwo);
  await verifyBoard(guestTwo, "puzzle on another device");
  await auditResponsive(hostLobby, "puzzle board");

  // ---- Phase 2: a further PRAYER card must be rejected --------------------
  log("phase 2: drawing one more PRAYER card and placing it");
  let rejectionToast = null;
  for (let attempt = 0; attempt < 80 && !rejectionToast; attempt += 1) {
    const drawn = await drawCard(hostLobby);
    if (drawn.claim.category !== prayer.name_ar || !(await fitsStage(drawn.claim))) {
      await returnCard(hostLobby);
      continue;
    }
    await shot(hostLobby, "25-category-full-before-place.png");
    await placeCard(hostLobby);
    rejectionToast = await waitFor(
      async () => (await readBoard(hostLobby)).toasts.find(toast => toast.includes("هذه المجموعة اكتملت")) ?? null,
      { label: "the category-full toast", timeout: 10000 }
    ).catch(() => null);
  }
  check(
    rejectionToast === REJECTION_MESSAGE,
    "placing a card from a full category is rejected with the exact Arabic message",
    String(rejectionToast)
  );
  await shot(hostLobby, "25-category-full-rejection.png");

  const boardAfterReject = await readBoard(hostLobby);
  check(!boardAfterReject.claim, "the rejected card leaves the claim panel");
  const prayerAfterReject = boardAfterReject.counters.find(counter => counter.name === prayer.name_ar);
  check(
    prayerAfterReject.accepted === 2,
    "the rejected card does not raise the PRAYER counter",
    String(prayerAfterReject.accepted)
  );

  const returnedClaim = await sql(
    `select claims.status
       from public.card_claims claims
       join public.game_sessions sessions on sessions.id = claims.session_id
       join public.game_rooms rooms on rooms.id = sessions.room_id
      where rooms.code = $1
      order by claims.id desc
      limit 1`,
    [code]
  );
  check(
    returnedClaim[0]?.status === "returned",
    "the rejected claim is recorded as returned to the deck",
    returnedClaim[0]?.status
  );

  // ---- Phase 3: play the room to completion -------------------------------
  log("phase 3: playing both teams to completion");
  let rounds = 0;
  let completed = false;
  while (rounds < 120 && !completed) {
    rounds += 1;
    for (const [label, page] of players) {
      const board = await readBoard(page);
      if (board.results || teamFinished(board)) continue;
      if (board.claim) {
        if (await shouldPlace(board)) await placeCard(page);
        else await returnCard(page);
        continue;
      }
      if (teamWaiting(board) || board.deckCount <= 0) continue;
      const drawn = await drawCard(page);
      if (!drawn.claim) continue;
      if (await shouldPlace(drawn)) await placeCard(page);
      else await returnCard(page);
      if (label === "guest-one") {
        // The two-player team acts twice per round so both teams progress.
        const next = await readBoard(page);
        if (!next.results && !teamFinished(next) && !teamWaiting(next) && !next.claim && next.deckCount > 0) {
          const second = await drawCard(page);
          if (!second.claim) continue;
          if (await shouldPlace(second)) await placeCard(page);
          else await returnCard(page);
        }
      }
    }
    completed = (await Promise.all(players.map(([, page]) => readBoard(page)))).every(board => board.results);
  }

  const sawCompletion = await Promise.all(players.map(([, page]) => page.evaluate(() => Boolean(window.__puzzleCompleted))));
  check(
    sawCompletion.some(Boolean),
    "a completed stage shows its whole picture before the next stage",
    JSON.stringify(sawCompletion)
  );

  // ---- Results ------------------------------------------------------------
  for (const [label, page] of players) {
    const board = await waitFor(
      async () => {
        const current = await readBoard(page);
        return current.results ? current : null;
      },
      { label: `${label} to reach the results screen`, timeout: 30000 }
    );
    check(/أحسنتم يا/.test(board.heading ?? ""), `${label} sees the completed-screen greeting`, board.heading);
    check(
      board.toasts.includes(COMPLETION_TOAST),
      `${label} received the room-complete toast`,
      board.toasts.join(" | ")
    );
  }

  const ending = hostLobby.getByTestId("story-ending");
  await ending.waitFor({ timeout: 10000 });
  const endingText = (await ending.textContent()) ?? "";
  check(
    endingText.includes(STORY_CONCLUSION) && endingText.includes("اكتشاف الفصل") && endingText.includes("التعاون يكشف الصورة كلها"),
    "the results screen tells the story's ending with the team's discoveries and the learning summary",
    endingText.slice(0, 200)
  );
  await shot(hostLobby, "26-story-ending.png");

  // Achievements: earned on the server from the game's own records.
  const achievements = await hostLobby.locator('[data-testid="achievements"] li').evaluateAll(nodes =>
    nodes.map(node => [node.dataset.achievement, node.dataset.earned])
  );
  check(achievements.length === 7, "the results screen lists every achievement", JSON.stringify(achievements));
  check(
    achievements.some(([id, earned]) => id === "journey-complete" && earned === "true"),
    "a team that completed the story earns the journey achievement",
    JSON.stringify(achievements)
  );
  // Which achievements a player earns depends on how the round went (the
  // server's rules are unit-tested in worker/achievements.test.ts); a player
  // may fairly earn all seven, which this check used to treat as a failure.
  // Here every player's gallery must draw each one as its flag says.
  const galleries = await Promise.all(
    players.map(async ([label, page]) => [
      label,
      await page.locator('[data-testid="achievements"] li').evaluateAll(nodes =>
        nodes.map(node => ({
          id: node.dataset.achievement,
          earned: node.dataset.earned,
          drawnLocked: node.classList.contains("is-locked"),
        }))
      ),
    ])
  );
  check(
    galleries.every(([, list]) => list.length === 7 && list.every(item => item.drawnLocked === (item.earned === "false"))),
    "achievements not earned stay locked, earned ones are unlocked, for every player",
    JSON.stringify(galleries)
  );
  if (!galleries.some(([, list]) => list.some(item => item.earned === "false")))
    log("note: every player earned every achievement this round");
  await hostLobby.locator('[data-testid="achievements"]').scrollIntoViewIfNeeded();
  await shot(hostLobby, "26-achievements.png");

  const results = await hostLobby.evaluate(() => {
    const text = node => (node?.textContent || "").replace(/\s+/g, " ").trim();
    return {
      groups: [...document.querySelectorAll(".category-results__group")].map(group => ({
        name: text(group.querySelector(".card-category-badge")),
        count: text(group.querySelector(".category-results__group-head small")),
        cards: [...group.querySelectorAll("li")].map(item => text(item)),
      })),
      emptyGroups: document.querySelectorAll(".category-results__empty").length,
    };
  });
  check(results.groups.length === 3, "the results screen groups accepted cards by the three categories", String(results.groups.length));
  check(
    results.groups.every(group => group.cards.length > 0),
    "every category group lists at least one accepted card",
    JSON.stringify(results.groups)
  );
  check(
    results.groups.some(group => group.name === prayer.name_ar),
    "the results screen shows the PRAYER group by name",
    results.groups.map(group => group.name).join(", ")
  );
  await auditResponsive(hostLobby, "game results");

  log("room controls: results report and CSV export");
  await host.locator(".room-list-item", { hasText: code }).click();
  await host.getByRole("button", { name: /تقرير النتائج/ }).click();
  const reportDialog = host.getByRole("dialog");
  await reportDialog.locator(".room-report__body").waitFor({ timeout: 20000 });
  check(
    (await reportDialog.locator("tr.is-removed").count()) === 1,
    "the report lists the removed player, marked as removed"
  );
  await shot(host, "27-results-report.png");
  await auditResponsive(host, "results report dialog");
  const [download] = await Promise.all([
    host.waitForEvent("download"),
    reportDialog.getByTestId("room-report-download").click(),
  ]);
  // Kept next to the screenshots when they are saved; otherwise read from
  // Playwright's own temporary copy (CI runs without --screenshots).
  let csvPath = await download.path();
  if (screenshots) {
    csvPath = path.join(screenshots, download.suggestedFilename());
    await download.saveAs(csvPath);
  }
  const csvBytes = await import("node:fs/promises").then(fs => fs.readFile(csvPath));
  const csvText = csvBytes.toString("utf8");
  check(csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf, "the CSV starts with a UTF-8 byte-order mark for Excel");
  check(download.suggestedFilename().includes(code), "the CSV file name contains the room code", download.suggestedFilename());
  check(csvText.includes("Teal Player") && csvText.includes("Gold Mate"), "the CSV contains every player");
  await host.keyboard.press("Escape");
  await shot(hostLobby, "26-category-results.png");

  // ---- Admin dashboard, after a real game -----------------------------------
  log("admin dashboard: live numbers from the finished game");
  await host.goto(url("/workspace"), { waitUntil: "domcontentloaded" });
  const dashboard = host.getByTestId("admin-dashboard");
  await dashboard.waitFor({ timeout: 30000 });
  await waitFor(async () => (await dashboard.getByTestId("dash-leaderboard").locator("tbody tr").count()) > 0, {
    label: "the dashboard leaderboard to list the players who scored",
  });
  const leaderboardText = await dashboard.getByTestId("dash-leaderboard").innerText();
  check(
    leaderboardText.includes("Teal Player") || leaderboardText.includes("Gold Mate"),
    "the dashboard leaderboard shows real players from the finished game"
  );
  check((await dashboard.getByTestId("dash-kpi").count()) === 4, "the dashboard shows its four headline numbers");
  check((await host.getByTestId("dash-first-room").count()) === 0, "a super admin never sees the first-room message");
  await host.waitForTimeout(1200); // entrance animations
  await shot(host, "27-admin-dashboard.png");
  await auditResponsive(host, "admin dashboard with live data");

  // ---- Database agreement -------------------------------------------------
  log("database: checking the persisted outcome");
  const room = await sql("select id, status from public.game_rooms where code = $1", [code]);
  check(room[0]?.status === "completed", "the room is completed in the database", room[0]?.status);

  const acceptedByCategory = await sql(
    `select categories.code, count(*)::int as accepted
       from public.accepted_stage_cards accepted
       join public.card_categories categories on categories.id = accepted.category_id
       join public.game_rooms rooms on rooms.id = accepted.game_room_id
      where rooms.code = $1
      group by 1
      order by 1`,
    [code]
  );
  const acceptedCount = code2 => acceptedByCategory.find(row => row.code === code2)?.accepted ?? 0;
  check(acceptedCount("PRAYER") >= 2, "at least two PRAYER cards were accepted", JSON.stringify(acceptedByCategory));
  check(acceptedCount("SITUATION") >= 1, "at least one SITUATION card was accepted", JSON.stringify(acceptedByCategory));
  check(acceptedCount("RESPONSE") >= 1, "at least one RESPONSE card was accepted", JSON.stringify(acceptedByCategory));

  const progress = await sql(
    `select progress.team_id, categories.code, progress.accepted_count
       from public.game_stage_category_progress progress
       join public.card_categories categories on categories.id = progress.category_id
       join public.game_rooms rooms on rooms.id = progress.game_room_id
      where rooms.code = $1
      order by 1, 2`,
    [code]
  );
  const teams = [...new Set(progress.map(row => row.team_id))];
  check(teams.length >= 2, "both teams recorded category progress", teams.join(", "));
  for (const team of teams) {
    const rows = progress.filter(row => row.team_id === team);
    const codes = rows.map(row => row.code);
    check(
      ["PRAYER", "SITUATION", "RESPONSE"].every(code2 => codes.includes(code2)),
      `team ${team} has progress in all three categories`,
      codes.join(", ")
    );
    check(
      rows.every(row => row.accepted_count >= 1),
      `team ${team} accepted at least the required card in every category`,
      JSON.stringify(rows)
    );
  }
  check(
    progress.some(row => row.code === "PRAYER" && row.accepted_count === 2),
    "the database kept the extra PRAYER card from the maximum-mode ceiling",
    JSON.stringify(progress.filter(row => row.code === "PRAYER"))
  );

  const stageProgress = await sql(
    `select progress.team_id, progress.revealed_pieces, progress.total_pieces, progress.status
       from public.team_stage_progress progress
       join public.game_sessions sessions on sessions.id = progress.session_id
       join public.game_rooms rooms on rooms.id = sessions.room_id
      where rooms.code = $1
      order by 1`,
    [code]
  );
  check(stageProgress.length > 0, "team stage progress was recorded", JSON.stringify(stageProgress));
  check(
    stageProgress.every(row => row.status === "completed"),
    "every team completed its stage",
    JSON.stringify(stageProgress.map(row => [row.team_id, row.status]))
  );
  check(
    stageProgress.every(row => row.revealed_pieces === row.total_pieces),
    "every team revealed the whole puzzle",
    JSON.stringify(stageProgress.map(row => [row.revealed_pieces, row.total_pieces]))
  );

  const activeClaims = await sql(
    `select count(*)::int as count
       from public.card_claims claims
       join public.game_sessions sessions on sessions.id = claims.session_id
       join public.game_rooms rooms on rooms.id = sessions.room_id
      where rooms.code = $1 and claims.status = 'claimed'`,
    [code]
  );
  check(activeClaims[0]?.count === 0, "no claim is left open after the run", String(activeClaims[0]?.count));

  const rejections = await sql(
    `select count(*)::int as count
       from public.card_claims claims
       join public.game_sessions sessions on sessions.id = claims.session_id
       join public.game_rooms rooms on rooms.id = sessions.room_id
      where rooms.code = $1 and claims.status = 'returned'`,
    [code]
  );
  check(rejections[0]?.count >= 1, "the run recorded at least one returned card", String(rejections[0]?.count));

  // ---- Team assignment: players choose, and race for the last seat --------
  log("team modes: a room where players choose their team");
  await host.goto(url("/workspace/rooms"), { waitUntil: "domcontentloaded" });
  await host.getByRole("button", { name: /غرفة جديدة/ }).click();
  await host.getByLabel("اسم الغرفة").fill("اختيار الفرق");
  await host.getByLabel("القصة").selectOption(storyValue);
  await host.getByLabel("عدد الفرق").fill("2");
  await host.getByLabel("لاعبون لكل فريق").fill("1");
  await host.locator(".team-mode-option", { hasText: "اللاعب يختار" }).click();
  await host.getByLabel("السماح للاعب بتغيير فريقه بعد الاختيار").uncheck();
  await auditResponsive(host, "room creation form with team modes");
  await shot(host, "28-team-mode-form.png");
  await host.getByRole("button", { name: /إنشاء الغرفة/ }).click();
  const pickCode = await waitFor(
    async () => {
      const text = await host.locator(".room-share strong").first().textContent().catch(() => null);
      return text && text.trim() !== code ? text.trim() : null;
    },
    { label: "the team-choice room code" }
  );
  const pickRoom = await sql(
    "select team_assignment_mode, allow_team_switch from public.game_rooms where code = $1",
    [pickCode]
  );
  check(
    pickRoom[0]?.team_assignment_mode === "choose" && pickRoom[0]?.allow_team_switch === false,
    "the room is stored with the 'choose' mode and frozen choices",
    JSON.stringify(pickRoom[0])
  );
  await host.getByTestId("room-team-mode").waitFor({ timeout: 20000 });

  // These guests race for one seat on purpose; the loser's refused request
  // (HTTP 409) is logged by the browser, so they are not wired to the shared
  // console-error collector. Uncaught page errors are still collected.
  const chooserPages = [];
  for (const name of ["Chooser One", "Chooser Two"]) {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(`${name}: ${error.message}`));
    await page.goto(url(`/join/${pickCode}`), { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder("اكتب اسمك هنا").fill(name);
    await page.getByRole("button", { name: /دخول اللوبي/ }).click();
    await page.getByTestId("join-team-prompt").waitFor({ timeout: 30000 });
    chooserPages.push(page);
  }
  check(
    (await sql(
      "select count(*)::int as n from public.room_players p join public.game_rooms r on r.id = p.room_id where r.code = $1 and p.team_id is null",
      [pickCode]
    ))[0]?.n === 2,
    "players join a 'choose' room without a team"
  );
  await shot(chooserPages[0], "28-team-choice-lobby.png");

  const pickTeams = await sql(
    "select t.id from public.room_teams t join public.game_rooms r on r.id = t.room_id where r.code = $1 order by t.id",
    [pickCode]
  );
  const [firstTeam, secondTeam] = pickTeams.map(row => Number(row.id));
  // The race is run against the server, not the UI: clicking both buttons can
  // let the first choice reach the second screen first (its button is then
  // disabled), which tests the UI rather than the lock. Each page sends its
  // own player's request with its own guest session, released together.
  const chooserIds = await sql(
    "select p.id, p.display_name from public.room_players p join public.game_rooms r on r.id = p.room_id where r.code = $1",
    [pickCode]
  );
  const idFor = name => Number(chooserIds.find(row => row.display_name === name)?.id);
  const raceResults = await Promise.all(
    chooserPages.map((page, index) =>
      page.evaluate(
        async ({ playerId, teamId, guestKey }) => {
          const guestSession = window.localStorage.getItem(guestKey);
          const response = await fetch("/api/trpc/rooms.chooseTeam?batch=1", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ 0: { json: { playerId, guestSession, teamId } } }),
          });
          return response.status;
        },
        {
          playerId: idFor(index === 0 ? "Chooser One" : "Chooser Two"),
          teamId: firstTeam,
          guestKey: "storyquest-guest-session",
        }
      )
    )
  );
  check(
    raceResults.filter(status => status === 200).length === 1 && raceResults.includes(409),
    "two players racing for the last seat: exactly one gets it, the other is refused (409)",
    raceResults.join(", ")
  );
  const loser = chooserPages[raceResults.findIndex(status => status !== 200)];
  const winner = chooserPages[raceResults.findIndex(status => status === 200)];
  if (loser) {
    await waitFor(
      async () => ((await loser.getByTestId(`join-team-pick-${firstTeam}`).isDisabled()) ? true : null),
      { label: "the full team's button is disabled for the other player" }
    );
    check(true, "the other player sees the taken team as full");
    await loser.getByTestId(`join-team-pick-${secondTeam}`).click();
  }
  const seatedRows = await waitFor(
    async () => {
      const rows = await sql(
        "select p.team_id from public.room_players p join public.game_rooms r on r.id = p.room_id where r.code = $1 order by p.team_id",
        [pickCode]
      );
      return rows.every(row => row.team_id !== null) ? rows : null;
    },
    { label: "both choosers seated" }
  );
  check(
    seatedRows.map(row => Number(row.team_id)).join(",") === `${firstTeam},${secondTeam}`,
    "each team holds exactly its one seat",
    JSON.stringify(seatedRows)
  );
  await waitFor(async () => ((await winner.locator(".join-team__pick").count()) === 0 ? true : null), {
    label: "switching is hidden once a choice is final",
  });
  check(true, "a player cannot switch once the room freezes choices");
  await shot(winner, "28-team-chosen.png");
  await host.locator(".room-list-item", { hasText: pickCode }).click();
  await host.locator(".room-player-move").first().waitFor({ timeout: 20000 });
  // The host's list fills in as the room refreshes: the second seat can land
  // a moment after the first.
  const moveControls = await waitFor(
    async () => {
      const count = await host.locator(".room-player-move").count();
      return count === 2 ? count : null;
    },
    { label: "a move control for each seated player", timeout: 20000 }
  ).catch(async () => host.locator(".room-player-move").count());
  check(moveControls === 2, "the host can move each player to another team", String(moveControls));
  await shot(host, "28-team-host-move.png");

  // The host closes a team: nobody joins, leaves or is moved until it reopens.
  const firstTeamCard = host.locator(".room-team", { has: host.locator(".room-team-lock") }).first();
  await firstTeamCard.locator(".room-team-lock").click();
  await waitFor(async () => ((await host.locator('.room-team[data-locked="true"]').count()) === 1 ? true : null), {
    label: "the host's lobby shows the closed team",
  });
  const lockedRows = await sql(
    "select t.locked from public.room_teams t join public.game_rooms r on r.id = t.room_id where r.code = $1 order by t.id",
    [pickCode]
  );
  check(
    lockedRows.map(row => row.locked).join(",") === "true,false",
    "closing a team is stored on the server",
    JSON.stringify(lockedRows)
  );
  check(
    (await host.locator(".room-player-move").count()) === 0,
    "nobody can be moved into or out of a closed team",
    String(await host.locator(".room-player-move").count())
  );
  await shot(host, "28-team-closed.png");
  await firstTeamCard.locator(".room-team-lock").click();
  await waitFor(async () => ((await host.locator('.room-team[data-locked="true"]').count()) === 0 ? true : null), {
    label: "the team reopens",
  });
  check(true, "the host can reopen a closed team");

  // Starting before everyone is ready asks the host first; waiting changes nothing.
  await host.getByRole("button", { name: /بدء الجلسة/ }).click();
  const warnings = host.getByTestId("start-warnings");
  await warnings.waitFor({ timeout: 20000 });
  check(
    /لم يضغطوا/.test((await warnings.textContent()) ?? ""),
    "starting with players not ready shows what is missing and asks to confirm",
    (await warnings.textContent()) ?? ""
  );
  await shot(host, "28-start-confirm.png");
  await host.getByRole("button", { name: "انتظار" }).click();
  const stillLobby = await sql("select status from public.game_rooms where code = $1", [pickCode]);
  check(stillLobby[0]?.status === "lobby", "choosing to wait does not start the room", JSON.stringify(stillLobby));
  for (const page of chooserPages) await page.context().close();

  // ---- Stage groups: one group per stage, started by itself ---------------
  log("stage groups: a room where every group plays one stage");
  await sql(
    `update public.stories set auto_start = true, description = $2 where id = $1`,
    [Number(storyValue), "قصة بناء السور في اثنين وخمسين يومًا."]
  );
  await sql(`update public.story_stages set description = 'وصف المرحلة ' || stage_number where story_id = $1`, [
    Number(storyValue),
  ]);
  await host.goto(url("/workspace/rooms"), { waitUntil: "domcontentloaded" });
  await host.getByRole("button", { name: /غرفة جديدة/ }).click();
  await host.getByLabel("اسم الغرفة").fill("مجموعات المراحل");
  await host.getByLabel("القصة").selectOption(storyValue);
  await host.locator(".team-mode-option", { hasText: "مجموعة لكل مرحلة" }).click();
  await host.getByTestId("stage-group-count").waitFor({ timeout: 10000 });
  check(
    /2/.test((await host.getByTestId("stage-group-count").textContent()) ?? ""),
    "the room form shows one group per stage of the chosen story",
    (await host.getByTestId("stage-group-count").textContent()) ?? ""
  );
  await host.getByLabel("لاعبون لكل مرحلة").fill("1");
  await auditResponsive(host, "room creation form with stage groups");
  await shot(host, "29-stage-room-form.png");
  await host.getByRole("button", { name: /إنشاء الغرفة/ }).click();
  const stageCode = await waitFor(
    async () => {
      const text = await host.locator(".room-share strong").first().textContent().catch(() => null);
      return text && ![code, pickCode].includes(text.trim()) ? text.trim() : null;
    },
    { label: "the stage room code" }
  );
  const stageGroups = await sql(
    `select r.play_mode, r.team_assignment_mode, t.id, t.max_players, s.stage_number
       from public.game_rooms r
       join public.room_teams t on t.room_id = r.id
       join public.story_stages s on s.id = t.assigned_stage_id
      where r.code = $1
      order by s.stage_number`,
    [stageCode]
  );
  check(
    stageGroups.length === 2 &&
      stageGroups.every(row => row.play_mode === "stages" && row.team_assignment_mode === "choose" && row.max_players === 1) &&
      stageGroups.map(row => row.stage_number).join(",") === "1,2",
    "the room holds one group per stage, in story order",
    JSON.stringify(stageGroups)
  );
  const groupFor = number => Number(stageGroups.find(row => Number(row.stage_number) === number)?.id);

  const stagePages = [];
  for (const [name, stageNumber] of [["Gate Builder", 2], ["Wall Builder", 1]]) {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(`${name}: ${error.message}`));
    await page.goto(url(`/join/${stageCode}`), { waitUntil: "domcontentloaded" });
    await page.getByTestId("join-program-logo").waitFor({ timeout: 30000 });
    if (!stagePages.length) {
      check(
        (await page.getByTestId("join-program-logo").evaluate(image => image.complete && image.naturalWidth > 0)) &&
          /اثنين وخمسين/.test((await page.getByTestId("join-story-summary").textContent()) ?? ""),
        "the room board shows the program logo and the story summary"
      );
      await auditResponsive(page, "stage room board before joining");
      await shot(page, "29-stage-room-board.png");
    }
    await page.getByPlaceholder("اكتب اسمك هنا").fill(name);
    await page.getByRole("button", { name: /اختر مرحلتك/ }).click();
    await page.getByTestId("join-stage-2").waitFor({ timeout: 30000 });
    if (!stagePages.length) {
      check(
        /البوابات/.test((await page.getByTestId("join-stage-2").textContent()) ?? "") &&
          /وصف المرحلة 2/.test((await page.getByTestId("join-stage-2").textContent()) ?? ""),
        "each stage card shows its number, title and description"
      );
      await auditResponsive(page, "stage picker");
      await shot(page, "29-stage-picker.png");
    }
    stagePages.push({ page, stageNumber });
  }
  check(
    (await sql(`select status from public.game_rooms where code = $1`, [stageCode]))[0]?.status === "lobby",
    "the stage room waits while a stage is still open"
  );
  for (const { page, stageNumber } of stagePages) {
    await page.getByTestId(`join-team-pick-${groupFor(stageNumber)}`).click();
  }
  // The story starts by itself once every group is full.
  for (const { page } of stagePages) {
    await page.waitForURL(/\/play\//, { timeout: 60000 });
  }
  check(true, "the round starts by itself once every stage group is full");
  const groupProgress = await sql(
    `select s.stage_number, p.status
       from public.team_stage_progress p
       join public.story_stages s on s.id = p.stage_id
       join public.game_sessions g on g.id = p.session_id
       join public.game_rooms r on r.id = g.room_id
      where r.code = $1
      order by s.stage_number`,
    [stageCode]
  );
  check(
    groupProgress.map(row => `${row.stage_number}:${row.status}`).join(",") === "1:playing,2:playing",
    "each group plays its own stage only",
    JSON.stringify(groupProgress)
  );

  const gate = stagePages.find(item => item.stageNumber === 2).page;
  await dismissStoryMoments(gate);
  await gate.getByTestId("stage-description").waitFor({ timeout: 20000 });
  check(
    /البوابات/.test((await gate.locator(".game-heading h1").textContent()) ?? "") &&
      /وصف المرحلة 2/.test((await gate.getByTestId("stage-description").textContent()) ?? ""),
    "the stage page shows the title above the picture and the description below it"
  );
  await shot(gate, "29-stage-board.png");
  const fitsGate = async claim => {
    const rows = await sql(
      `select c.stage_id = p.stage_id and not c.is_distractor as fits
         from public.card_claims cc
         join public.cards c on c.id = cc.card_id
         join public.team_stage_progress p
           on p.session_id = cc.session_id and p.team_id = cc.team_id and p.status = 'playing'
         join public.game_sessions s on s.id = cc.session_id
         join public.game_rooms r on r.id = s.room_id
        where r.code = $1 and cc.status = 'claimed' and c.title = $2
        limit 1`,
      [stageCode, claim.title]
    );
    return rows[0]?.fits === true;
  };
  let wrongAnswerChecked = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (await gate.getByTestId("stage-waiting").isVisible().catch(() => false)) break;
    const drawn = await drawCard(gate);
    // The last placement finished the stage: nothing was drawn, and the next
    // pass finds the waiting screen.
    if (!drawn.claim) continue;
    const fits = await fitsGate(drawn.claim);
    // The deck is drawn in random order: until the wrong answer has been
    // played, a fitting card goes back to the deck, so the stage cannot
    // complete before a misfit comes up (it used to, now and then).
    if (fits && !wrongAnswerChecked) await returnCard(gate);
    else if (fits) await placeCard(gate);
    else if (!wrongAnswerChecked) {
      // One deliberate wrong answer: the penalty message follows the selected
      // language, switched from the game screen itself.
      wrongAnswerChecked = true;
      await placeCard(gate);
      const feedback = gate.locator(".game-feedback--wrong");
      await feedback.waitFor({ timeout: 10000 });
      const arabic = ((await feedback.textContent()) ?? "").trim();
      check(
        /^إجابة غير صحيحة\. (عقوبة هذه الغرفة هي خصم .+|لا تُخصم نقاط في هذه الغرفة)، وتمت إعادة البطاقة إلى مجموعة البطاقات\.$/.test(arabic),
        "the wrong-answer penalty message is Arabic when Arabic is selected",
        arabic
      );
      await gate.getByTestId("language-toggle").tap();
      await waitFor(async () => (await gate.locator("html").getAttribute("dir")) === "ltr", { label: "the game screen to switch to English" });
      const english = ((await feedback.textContent()) ?? "").trim();
      check(
        /^Incorrect answer\. This room('s penalty is .+| deducts no points), and the card was returned to the deck\.$/.test(english),
        "the same message is English after switching the language on the game screen",
        english
      );
      await shot(gate, "29-wrong-answer-english.png");
      await gate.getByTestId("language-toggle").tap();
      await waitFor(async () => (await gate.locator("html").getAttribute("dir")) === "rtl", { label: "the game screen to switch back to Arabic" });
    } else await returnCard(gate);
  }
  check(wrongAnswerChecked, "the scenario exercised a wrong answer");
  await gate.getByTestId("stage-waiting").waitFor({ timeout: 20000 });
  check(true, "a group that completes its stage waits for the others, its picture clear");
  await auditResponsive(gate, "stage group waiting");
  await shot(gate, "29-stage-waiting.png");
  const finishBonus = await sql(
    `select l.points_delta, l.player_id
       from public.score_ledger l join public.game_rooms r on r.id = l.room_id
      where r.code = $1 and l.event_type = 'finish_bonus'`,
    [stageCode]
  );
  check(
    finishBonus.length === 1 && finishBonus[0].points_delta === 1 && finishBonus[0].player_id === null,
    "the first group to finish earns a point per group still playing",
    JSON.stringify(finishBonus)
  );

  // The host ends the session: everyone sees every stage, the winners and the ranking.
  await host.locator(".room-list-item", { hasText: stageCode }).click();
  await host.getByRole("button", { name: "إنهاء الجلسة" }).click();
  await host.getByRole("alertdialog").getByRole("button", { name: "إنهاء الجلسة" }).click();
  await gate.getByTestId("stage-gallery").waitFor({ timeout: 30000 });
  const galleryItems = await gate.locator(".stage-gallery li").count();
  const winningTeam = (await gate.getByTestId("winning-team").first().textContent()) ?? "";
  const winningPlayer = (await gate.getByTestId("winning-player").first().textContent()) ?? "";
  check(
    galleryItems === 2 && /البوابات/.test(winningTeam) && /Gate Builder/.test(winningPlayer),
    "the results show every stage's picture in order and announce the winning group and player",
    `${galleryItems} · ${winningTeam} · ${winningPlayer}`
  );
  await auditResponsive(gate, "stage room results");
  await shot(gate, "29-stage-results.png");
  for (const { page } of stagePages) await page.context().close();

  if (errors.length) {
    log(`page errors: ${errors.join(" | ")}`);
    failures.push(...errors.map(error => `page error — ${error}`));
  }

  return { code, players: players.length, rounds };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

let stack = null;
let browser = null;
let exitCode = 0;

try {
  const port = Number(option("port", 0)) || (await freePort());
  const baseUrl = baseUrlOption ?? `http://127.0.0.1:${port}`;
  const testSqlToken = process.env.STORYQUEST_LOCAL_SQL_TOKEN ?? (!baseUrlOption ? randomBytes(32).toString("hex") : "");
  if (testSqlToken.length < 32) {
    throw new Error("A local SQL token is required; omit --url to start a protected local stack, or set STORYQUEST_LOCAL_SQL_TOKEN (32+ characters).");
  }

  if (!baseUrlOption) {
    buildStaticIfNeeded();
    log(`starting the local stack on port ${port}`);
    stack = await startStack(port, testSqlToken);
  }
  await waitForStack(baseUrl);
  log(`stack ready at ${baseUrl}`);
  const untrustedSqlResponse = await fetch(`${baseUrl}${SUPABASE_PREFIX}/__test__/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql: "select 1" }),
  });
  check(untrustedSqlResponse.status === 404, "test SQL endpoint rejects requests without the private token");
  if (untrustedSqlResponse.status !== 404) throw new Error("the local test SQL endpoint is not protected");

  browser = await chromium.launch({
    headless,
    // Lets sandboxes with a preinstalled Chromium reuse it instead of downloading.
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  log(`browser launched (${headless ? "headless" : "headed"} chromium)`);

  const result = await runScenario({
    baseUrl,
    browser,
    screenshots: screenshotsDir ? path.resolve(ROOT, screenshotsDir) : null,
    testSqlToken,
  });
  log(`scenario finished: room ${result.code}, ${result.players} players, ${result.rounds} rounds`);
} catch (error) {
  failures.push(`scenario aborted — ${error.message}`);
  log(`aborted: ${error.message}`);
  if (screenshotsDir) {
    for (const { label, page } of OPEN_PAGES) {
      await page
        .screenshot({ path: path.resolve(ROOT, screenshotsDir, `aborted-${label}.png`), fullPage: true })
        .catch(() => undefined);
    }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  if (stack) {
    stack.kill("SIGTERM");
    await sleep(500);
    if (stack.exitCode === null) stack.kill("SIGKILL");
  }
}

console.log("");
if (failures.length) {
  console.log(`[acceptance] FAILED — ${failures.length} problem(s):`);
  for (const failure of failures) console.log(`  - ${failure}`);
  exitCode = 1;
} else {
  console.log("[acceptance] PASSED — the browser acceptance run completed.");
}
process.exit(exitCode);
