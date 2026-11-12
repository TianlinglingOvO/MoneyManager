import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/*
 * Correctness rules only. Prettier owns formatting, and the two tsconfig projects
 * already reject unused locals, so nothing stylistic is configured here.
 */
export default tseslint.config(
  {
    ignores: ["node_modules/", "dist/", "dist-server/", "output/", "data/", "backups/", "drizzle/"]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // `declare global { namespace Express { … } }` is how Express request types are extended.
      "@typescript-eslint/no-namespace": ["error", { allowDeclarations: true }],
      // Underscore-prefixed names mark values that are destructured away or required by a signature.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }
      ]
    }
  },
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn"
    }
  },
  {
    files: ["scripts/**/*.mjs", "server/**/*.ts", "db/**/*.ts", "*.config.{js,ts}"],
    languageOptions: { globals: globals.node }
  },
  {
    // Tests parse arbitrary JSON tool results and stub partial objects.
    files: ["tests/**/*.{ts,tsx}"],
    rules: { "@typescript-eslint/no-explicit-any": "off" }
  },
  {
    files: ["public/**/*.js"],
    languageOptions: { globals: globals.browser, sourceType: "script" }
  }
);
