import { describe, expect, it } from "vitest";
import { isAllowedPagesDeployment } from "./deployment-target-guard.mjs";

describe("Cloudflare Pages deployment target guard", () => {
  it("allows preview only from trusted main/security branches", () => {
    expect(isAllowedPagesDeployment("preview", "refs/heads/security/room-password-hardening")).toBe(true);
    expect(isAllowedPagesDeployment("preview", "refs/heads/main")).toBe(true);
    expect(isAllowedPagesDeployment("preview", "refs/heads/feature/ui-fix")).toBe(false);
    expect(isAllowedPagesDeployment("preview", "refs/pull/1/merge")).toBe(false);
  });

  it("allows production only from main", () => {
    expect(isAllowedPagesDeployment("production", "refs/heads/main")).toBe(true);
    expect(isAllowedPagesDeployment("production", "refs/heads/security/room-password-hardening")).toBe(false);
    expect(isAllowedPagesDeployment("production", "refs/tags/v1.0.0")).toBe(false);
  });

  it("rejects unknown targets and empty refs", () => {
    expect(isAllowedPagesDeployment("staging", "refs/heads/main")).toBe(false);
    expect(isAllowedPagesDeployment("production", "")).toBe(false);
  });
});
