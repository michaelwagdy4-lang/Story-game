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

  it("keeps load testing local: no workflow or script targets a deployed Worker", () => {
    // Load tests must never put artificial players on production data.
    const loadTest = read("scripts/load-test.mjs");
    expect(loadTest).not.toMatch(/LOAD_TARGET_URL|LOAD_DATABASE_URL|workers\.dev/);
    expect(loadTest).toContain("startLocalTarget()");
    for (const name of ["ci.yml", "deploy-worker.yml", "mobile.yml", "deploy-cloudflare-pages.yml"]) {
      expect(read(`.github/workflows/${name}`)).not.toContain("load:test");
    }
    expect(read("wrangler.worker.jsonc")).not.toContain('"env"');
  });
});
