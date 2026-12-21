import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["artifacts/**", "contracts/**", "third-party/**", "**/dist/**"],
  },
  {
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "off",
    },
    files: ["**/*.{js,mjs,jsx}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-regex-spaces": "off",
      "no-unused-vars": "off",
      "no-useless-escape": "off",
    },
  },
];
