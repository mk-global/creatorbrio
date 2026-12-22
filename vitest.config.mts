import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Owns the run's browser profiles and checks no browser outlives the run;
    // in CI also builds the app the browser tests start (tests/global-setup.ts).
    globalSetup: ["tests/global-setup.ts"],
    // Closes the export browser each test file launched (#204).
    // Gives each file its own parent for the Design Agent's temporary
    // folders, never the real one (tests/setup/server-temp-root.ts).
    setupFiles: ["tests/setup/close-export-browser.ts", "tests/setup/server-temp-root.ts"],
    // Storage tests redirect the data directory by changing the working
    // directory, which is only available in child processes, not worker
    // threads. Running one file at a time keeps that switch deterministic.
    pool: "forks",
    fileParallelism: false,
    // Many tests start real processes or run whole production passes on a
    // machine other work shares, so these limits only end a test, a set-up or
    // a cleanup that hangs: they measure nothing. The slowest seen to pass
    // without a limit of its own took 8.5 s, on a loaded machine. A test that
    // must notice something being slow asserts that itself.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
