import { defineConfig } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "react/no-unescaped-entities": "off",
      // Security-relevant core rules for code that must never execute
      // untrusted strings or shell commands.
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='child_process'][callee.property.name=/^(exec|execSync|spawn|spawnSync)$/]",
          message: "Do not spawn OS processes from application code.",
        },
      ],
    },
  },
  {
    // The sanitiser tests intentionally feed `javascript:` URLs in as
    // fixtures; asserting that they are rejected requires writing them.
    files: ["tests/**/*.ts"],
    rules: {
      "no-script-url": "off",
    },
  },
]);

export default eslintConfig;
