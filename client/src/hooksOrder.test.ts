// Regression guard for production React error #310 ("Rendered more hooks than
// during the previous render").
//
// The live crash came from ContentStudio declaring
// `trpc.content.saveStageCategoryLimits.useMutation(...)` *after* its
// loading/permission early returns: the first render returned early, the next
// one reached the mutation, and React's hook list grew (`useMutation` →
// `useState` in the minified stack trace). This test lints every client source
// file with the Rules of Hooks and also proves the rule still catches the exact
// shape of the original bug, so the class of error cannot come back silently.

import { ESLint } from "eslint";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const CLIENT = path.join(ROOT, "client", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [full] : [];
  });
}

const eslint = new ESLint({ cwd: ROOT });

async function hookViolations(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter(message => message.ruleId === "react-hooks/rules-of-hooks" || message.ruleId === "eliora/member-hooks");
}

describe("Rules of Hooks (React error #310 regression)", () => {
  it("flags a mutation hook declared after an early return", async () => {
    const buggy = `
      import { trpc } from "@/lib/trpc";
      export default function Studio({ loading }: { loading: boolean }) {
        if (loading) return null;
        const save = trpc.content.saveStageCategoryLimits.useMutation();
        return <button onClick={() => save.mutate({} as never)} />;
      }
    `;
    const violations = await hookViolations(buggy, path.join(CLIENT, "pages", "__Fixture.tsx"));
    expect(violations.length).toBeGreaterThan(0);
  });

  it("keeps ContentStudio's hooks above its early returns", () => {
    const source = readFileSync(path.join(CLIENT, "pages", "ContentStudio.tsx"), "utf8");
    const mutation = source.indexOf("saveStageCategoryLimits.useMutation");
    const firstEarlyReturn = source.indexOf("if (auth.loading || foundation.isLoading)");
    expect(mutation).toBeGreaterThan(-1);
    expect(firstEarlyReturn).toBeGreaterThan(-1);
    expect(mutation).toBeLessThan(firstEarlyReturn);
  });

  it(
    "finds no conditional hook calls anywhere in the client",
    async () => {
      const problems: string[] = [];
      for (const file of sourceFiles(CLIENT)) {
        const violations = await hookViolations(readFileSync(file, "utf8"), file);
        for (const v of violations) problems.push(`${path.relative(ROOT, file)}:${v.line} ${v.message}`);
      }
      expect(problems).toEqual([]);
    },
    60_000
  );
});
