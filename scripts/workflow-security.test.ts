import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

describe("CI/CD secret boundary", () => {
  it("keeps Pages deployment in Actions preview-only", () => {
    const workflow = read(".github/workflows/deploy-cloudflare-pages.yml");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("options: [preview]");
    expect(workflow).toContain("--branch=preview");
    expect(workflow).not.toContain("push:");
    expect(workflow).not.toContain("--branch=main");
    expect(workflow).not.toContain("production:");
  });

  it("allows signed mobile artifacts only from main", () => {
    const workflow = read(".github/workflows/mobile.yml");
    expect(workflow).toContain("inputs.build_release && github.ref == 'refs/heads/main'");
    expect(workflow).not.toContain("if: github.event_name == 'workflow_dispatch' && inputs.build_release\n");
  });

  it("keeps the staging capacity workflow away from production", () => {
    const workflow = read(".github/workflows/staging.yml");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toContain("push:");
    expect(workflow).not.toContain("workflow_run:");
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    // Every deploy and secret write names the staging environment.
    const wranglerLines = workflow.split("\n").filter(line => /wrangler (deploy|secret)/.test(line));
    expect(wranglerLines.length).toBeGreaterThan(0);
    for (const line of wranglerLines) expect(line).toContain("--env staging");
    expect(workflow).not.toContain("worker:deploy");
    expect(workflow).not.toContain("secrets.SUPABASE_SERVICE_ROLE_KEY");
    expect(workflow).toContain("STAGING_CONFIRM: staging");
    const config = read("wrangler.worker.jsonc");
    expect(config).toContain('"name": "storyquest-staging"');
  });
});
