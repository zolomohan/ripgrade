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
    // Local database plus compiled test output — not source.
    "data/**",
    // The macOS app: seven fetched binaries and their trees, the assembled
    // bundle, and Rust build output. Somebody else's JavaScript ships inside
    // Python and Node, and it is not this project's to have opinions about.
    "vendor/**",
    "dist/**",
    "src-tauri/target/**",
  ]),
]);

export default eslintConfig;
