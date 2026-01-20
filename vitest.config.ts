import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/lib/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/__mocks__/**", "src/__fixtures__/**"],
      thresholds: {
        lines: 19,
        functions: 30,
        branches: 14,
        statements: 20,
      },
    },
    alias: {
      "@raycast/api": resolve(__dirname, "src/__mocks__/@raycast/api.ts"),
    },
  },
});
