import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import memberHooks from "./eslint-rules/member-hooks.js";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "build/**",
      ".wrangler/**",
      "node_modules/**",
      "drizzle/meta/**",
      "archive/**",
      "client/public/**",
      "coverage/**",
      // Generated Capacitor shell: Gradle/Java plus the copied web bundle.
      "android/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { "react-hooks": reactHooks, eliora: { rules: { "member-hooks": memberHooks } } },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // react-hooks ignores lowercase member hooks such as tRPC's
      // `trpc.x.y.useMutation()` — the gap behind production React error #310.
      "eliora/member-hooks": "error",
      // The template ships deliberate `any` bridges around platform SDK payloads.
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["server/**/*.ts", "drizzle/**/*.ts", "*.config.ts", "eslint.config.js"],
    languageOptions: { globals: globals.node },
  }
);
