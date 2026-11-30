#!/usr/bin/env node
/**
 * Cloudflare deployment preflight for StoryQuest.
 *
 * Answers the questions that must be settled before a deploy, using only the
 * Cloudflare REST API and the token already in the environment:
 *
 *   1. Is CLOUDFLARE_API_TOKEN present, well-formed and active?
 *   2. Which accounts can it see, and which one should StoryQuest use?
 *   3. Does the Pages project exist, and what is its latest deployment?
 *   4. Which Workers and zones are visible?
 *   5. Which permissions are demonstrably present, and which are missing?
 *
 * Nothing is created, modified or deleted. The token is read from the
 * environment, sent only in the Authorization header, and never printed —
 * including in error messages, which are scrubbed before they reach stdout.
 *
 * Usage:
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
 *   CLOUDFLARE_PAGES_PROJECT=storyquest pnpm cf:preflight
 *
 *   node scripts/cloudflare-preflight.mjs --json
 *
 * Exit codes: 0 = ready to deploy, 1 = blocked (missing token/account/project
 * or a required permission), 2 = unexpected failure.
 */

const API = "https://api.cloudflare.com/client/v4";
const JSON_OUT = process.argv.includes("--json");

const token = (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
const wantAccount = (process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
const wantProject = (process.env.CLOUDFLARE_PAGES_PROJECT ?? "").trim() || "storyquest";

const report = {
  token: "absent",
  accountId: null,
  accountName: null,
  project: null,
  projectExists: null,
  workers: null,
  zones: null,
  permissions: {},
  blockers: [],
  checks: [],
};

function record(ok, label, detail) {
  report.checks.push({ ok, label, detail });
  if (!JSON_OUT) {
    const mark = ok === true ? "PASS" : ok === false ? "FAIL" : "INFO";
    const line = `[${mark}] ${label}${detail ? ` — ${detail}` : ""}`;
    console.log(line);
  }
}

function note(text) {
  report.checks.push({ ok: null, label: text });
  if (!JSON_OUT) console.log(`[INFO] ${text}`);
}

/** Remove anything that looks like this token from a string before printing. */
function scrub(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  if (token.length >= 8) text = text.split(token).join("<redacted>");
  // Cloudflare tokens are 40+ chars of [A-Za-z0-9_-]; scrub any bearer-looking run.
  return text.replace(/\b[A-Za-z0-9_-]{40,}\b/g, "<redacted>");
}

async function cf(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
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

function apiError(result) {
  const errors = result.body?.errors ?? [];
  return errors.map((e) => `${e.code}: ${e.message}`).join("; ") || `HTTP ${result.status}`;
}

function permitted(result) {
  if (result.status === 403) return false;
  if (result.status >= 200 && result.status < 300 && result.body?.success !== false) return true;
  return null;
}

async function main() {
  if (!token) {
    report.blockers.push(
      "CLOUDFLARE_API_TOKEN is not set in this environment, so no Cloudflare call could be authenticated.",
    );
    record(
      false,
      "Token present",
      "CLOUDFLARE_API_TOKEN is unset. Nothing can be verified without it.",
    );
    finish();
    return;
  }

  report.token = "present";
  record(true, "Token present", `loaded from the environment (${token.length} chars, value not printed)`);

  // --- 1. Token validity ---------------------------------------------------
  const verify = await cf("/user/tokens/verify");
  const tokenStatus = verify.body?.result?.status;
  if (verify.status === 200 && tokenStatus === "active") {
    record(true, "Token valid", "the API reports status=active");
  } else {
    record(false, "Token valid", scrub(apiError(verify)));
    report.blockers.push(
      `The token was rejected by /user/tokens/verify (${scrub(apiError(verify))}). Generate a new token.`,
    );
    finish();
    return;
  }

  // --- 2. Accounts ---------------------------------------------------------
  const accounts = await cf("/accounts?per_page=50");
  const accountList = accounts.body?.result ?? [];
  if (permitted(accounts) !== true) {
    record(false, "Account list", scrub(apiError(accounts)));
    report.blockers.push(
      "The token cannot list accounts (needs Account Settings:Read). Set CLOUDFLARE_ACCOUNT_ID manually and rerun.",
    );
  } else {
    const names = accountList.map((a) => `${a.name} (${a.id})`).join(", ") || "none";
    record(true, "Account list", names);
    report.permissions["Account Settings:Read"] = true;

    if (wantAccount) {
      const match = accountList.find((a) => a.id === wantAccount);
      if (match) {
        report.accountId = match.id;
        report.accountName = match.name;
        record(true, "Account selected", `${match.name} (${match.id}) from CLOUDFLARE_ACCOUNT_ID`);
      } else if (accountList.length === 0) {
        record(
          false,
          "Account selected",
          `CLOUDFLARE_ACCOUNT_ID is set but the token returned no accounts; the token's Account Resources probably exclude it.`,
        );
        report.blockers.push(
          "The token lists no accounts. Limit its Account Resources to the StoryQuest account, or set CLOUDFLARE_ACCOUNT_ID to an account the token can reach.",
        );
      } else {
        record(
          false,
          "Account selected",
          `CLOUDFLARE_ACCOUNT_ID=${wantAccount} is not in the accounts this token can see: ${names}`,
        );
        report.blockers.push("CLOUDFLARE_ACCOUNT_ID does not match any account the token can access.");
      }
    } else if (accountList.length === 1) {
      report.accountId = accountList[0].id;
      report.accountName = accountList[0].name;
      record(true, "Account selected", `${accountList[0].name} (${accountList[0].id}) — the only account`);
    } else if (accountList.length === 0) {
      record(false, "Account selected", "the token returned no accounts");
      report.blockers.push("No account is reachable with this token.");
    } else {
      record(
        false,
        "Account selected",
        `${accountList.length} accounts visible; set CLOUDFLARE_ACCOUNT_ID to one of: ${names}`,
      );
      report.blockers.push("Several accounts are visible, so CLOUDFLARE_ACCOUNT_ID must be chosen explicitly.");
    }
  }

  if (!report.accountId) {
    finish();
    return;
  }

  const acct = `/accounts/${report.accountId}`;

  // --- 3. Pages project ----------------------------------------------------
  const projects = await cf(`${acct}/pages/projects?per_page=50`);
  const projectList = projects.body?.result ?? [];
  if (permitted(projects) !== true) {
    record(false, "Pages:Read", scrub(apiError(projects)));
    report.permissions["Cloudflare Pages:Read"] = false;
    report.blockers.push("The token cannot read Pages projects (needs Cloudflare Pages:Edit or Read).");
  } else {
    report.permissions["Cloudflare Pages:Read"] = true;
    const names = projectList.map((p) => p.name).join(", ") || "none";
    record(true, "Pages projects", names);

    const project = projectList.find((p) => p.name === wantProject);
    if (!project) {
      report.projectExists = false;
      record(
        false,
        "Target project",
        `"${wantProject}" does not exist in this account (existing: ${names}).`,
      );
      report.blockers.push(
        `Create the Pages project "${wantProject}" (dashboard → Workers & Pages → Create → Pages, or \`wrangler pages project create ${wantProject}\`) before deploying.`,
      );
    } else {
      report.projectExists = true;
      report.project = {
        name: project.name,
        subdomain: project.subdomain,
        domains: project.domains ?? [],
        latest: project.latest_deployment
          ? {
              environment: project.latest_deployment.environment,
              url: project.latest_deployment.url,
              createdOn: project.latest_deployment.created_on,
            }
          : null,
      };
      record(
        true,
        "Target project",
        `"${project.name}" exists${project.subdomain ? ` at ${project.subdomain}` : ""}` +
          (project.domains?.length ? `; custom domains: ${project.domains.join(", ")}` : "; no custom domain"),
      );
      if (project.latest_deployment) {
        const d = project.latest_deployment;
        note(
          `Latest ${d.environment} deployment: ${d.url ?? "(no url)"} created ${d.created_on ?? "unknown"}`,
        );
      } else {
        note("The project has no deployments yet, so the Pages Function has never run on Cloudflare.");
      }
    }
  }

  // --- 4. Workers ----------------------------------------------------------
  const workers = await cf(`${acct}/workers/scripts`);
  if (permitted(workers) === true) {
    const list = workers.body?.result ?? [];
    report.workers = list.map((w) => w.id);
    report.permissions["Workers Scripts:Read"] = true;
    record(true, "Workers", report.workers.length ? report.workers.join(", ") : "none");
  } else {
    report.permissions["Workers Scripts:Read"] = false;
    record(false, "Workers", `not readable with this token (${scrub(apiError(workers))}) — optional`);
  }

  // --- 5. Zones ------------------------------------------------------------
  const zones = await cf("/zones?per_page=50");
  if (permitted(zones) === true) {
    const list = zones.body?.result ?? [];
    report.zones = list.map((z) => ({ id: z.id, name: z.name, status: z.status }));
    report.permissions["Zone:Read"] = true;
    record(
      true,
      "Zones",
      report.zones.length
        ? report.zones.map((z) => `${z.name} (${z.status})`).join(", ")
        : "none visible — the token needs Zone:Read and a zone resource for a custom domain",
    );
  } else {
    report.permissions["Zone:Read"] = false;
    record(false, "Zones", `not readable with this token (${scrub(apiError(zones))}) — optional`);
  }

  // --- 6. What still cannot be proven --------------------------------------
  report.permissions["Cloudflare Pages:Edit (write)"] = "unverified";
  note(
    "Pages write permission cannot be proven without a real deployment; it is confirmed only by the first successful deploy.",
  );

  finish();
}

function finish() {
  const ready = report.blockers.length === 0;
  if (JSON_OUT) {
    console.log(JSON.stringify({ ready, ...report }, null, 2));
  } else {
    console.log("\n--- summary ---");
    console.log(`account: ${report.accountName ?? "unknown"} ${report.accountId ?? "(no id)"}`);
    console.log(`project: ${wantProject} ${report.projectExists ? "(exists)" : "(missing)"}`);
    console.log(
      `permissions: ${Object.entries(report.permissions)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ") || "none verified"}`,
    );
    if (ready) {
      console.log("\nREADY — the token, account and Pages project check out. Next: deploy a preview.");
    } else {
      console.log("\nBLOCKED — resolve the following, then rerun `pnpm cf:preflight`:");
      for (const b of report.blockers) console.log(`  - ${b}`);
    }
  }
  process.exitCode = ready ? 0 : 1;
}

main().catch((error) => {
  console.error(`[FAIL] unexpected error: ${scrub(error?.stack ?? String(error))}`);
  process.exitCode = 2;
});
