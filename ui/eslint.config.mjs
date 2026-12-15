// Lint for real mistakes only: broken hook usage and a few always-wrong patterns.
// Style is not enforced.
import hooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", "src-tauri/**", "node_modules/**", "e2e/**", "test-results/**", "playwright-report/**"] },
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "react-hooks": hooks, "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-dupe-keys": "error",
      "no-dupe-else-if": "error",
      "no-unsafe-optional-chaining": "error",
      "no-async-promise-executor": "error",
      "no-loss-of-precision": "error",
      "no-self-assign": "error",
      "no-constant-binary-expression": "error",
      "use-isnan": "error",
      "valid-typeof": "error",
    },
  },
];
