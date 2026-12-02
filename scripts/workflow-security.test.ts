import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

describe("CI/CD secret boundary", () => {
  it("keeps Pages preview behind the trusted deployment guard", () => {
    const workflow = read(".github/workflows/deploy-cloudflare-pages.yml");
    expect(workflow).toContain("node scripts/deployment-target-guard.mjs");
    expect(read("scripts/deployment-target-guard.mjs")).toContain("sourceRef.startsWith(\"refs/heads/security/\")");
  });

  it("allows signed mobile artifacts only from main", () => {
    const workflow = read(".github/workflows/mobile.yml");
    expect(workflow).toContain("inputs.build_release && github.ref == 'refs/heads/main'");
    expect(workflow).not.toContain("if: github.event_name == 'workflow_dispatch' && inputs.build_release\n");
  });
});
