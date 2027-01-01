import { defineConfig } from "oxlint";
import convexPlugin from "@convex-dev/eslint-plugin";
import solid from "eslint-plugin-solid/configs/v2";

export default defineConfig({
  options: { typeAware: true, reportUnusedDisableDirectives: "error" },
  plugins: ["typescript"],
  jsPlugins: ["eslint-plugin-solid", "@convex-dev/eslint-plugin"],
  settings: solid.settings,
  ignorePatterns: [
    ".agents/skills/**",
    ".claude/skills/**",
    "convex/_generated/**",
    "dist",
    ".output",
    "file-routes.d.ts",
  ],
  rules: {
    "no-array-constructor": "error",
    "no-case-declarations": "error",
    "no-empty": "error",
    "no-fallthrough": "error",
    "no-prototype-builtins": "error",
    "no-regex-spaces": "error",
    "no-unexpected-multiline": "error",
    "no-useless-assignment": "error",
    "no-var": "error",
    "prefer-const": "error",
    "prefer-rest-params": "error",
    "prefer-spread": "error",
    "preserve-caught-error": "error",
    "typescript/ban-ts-comment": "error",
    "typescript/no-empty-object-type": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-namespace": "error",
    "typescript/no-require-imports": "error",
    "typescript/no-unnecessary-type-constraint": "error",
    "typescript/no-unsafe-function-type": "error",
  },
  overrides: [
    {
      files: ["**/*.{js,jsx,mjs,cjs}"],
      env: { browser: true, node: true },
      rules: { "no-undef": "error", "no-redeclare": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx,js,jsx}"],
      rules: solid.rules,
    },
    {
      files: ["convex/**/*.ts"],
      rules: {
        ...convexPlugin.configs.recommended[0].rules,
        "@convex-dev/no-collect-in-query": "error",
        "@convex-dev/require-access-control": [
          "error",
          {
            pattern: "^(require|assert|check|ensure|can|has|getMeDocument)",
          },
        ],
      },
    },
  ],
});
