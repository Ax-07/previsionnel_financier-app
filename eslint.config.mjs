import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Convention "_"-prefix pour les variables intentionnellement non utilisées.
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          varsIgnorePattern: "^_",
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  // Règles React Compiler arrivées avec eslint-config-next 16.5 : elles signalent
  // des motifs déjà présents (setState dans un effet, ref lue pendant le rendu…).
  // En avertissement le temps de corriger les composants concernés, puis à repasser en "error".
  {
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
    },
  },
  // Server actions : les casts `as any` sont nécessaires pour les champs
  // JSON Prisma (JsonValue vs InputJsonValue) — autoriser dans ce dossier.
  {
    files: ["src/app/actions/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
]);

export default eslintConfig;
