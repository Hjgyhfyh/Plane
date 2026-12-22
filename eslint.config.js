import globals from "globals";

export default [
  { ignores: ["dist/**", "release/**", "**/node_modules/**"] },
  {
    files: ["**/*.{js,mjs,cjs,jsx}"],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.node, ...globals.browser },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-constant-binary-expression": "error",
      "no-duplicate-case": "error",
      "no-unreachable": "error",
      "no-undef": "error",
    },
  },
];
