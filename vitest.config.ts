import { defineConfig } from "vitest/config";

// Every test drives real Git repositories, which is slow on a busy machine.
export default defineConfig({
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
