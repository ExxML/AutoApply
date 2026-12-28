import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/store-images",
  timeout: 45_000,
  expect: { timeout: 15_000 },
  use: { actionTimeout: 5_000 },
  workers: 3,
  fullyParallel: true,
  reporter: [["list"]],
  projects: [
    { name: "capture", testMatch: /capture\.spec\.ts/ },
    { name: "scenes", testMatch: /scenes\.spec\.ts/, dependencies: ["capture"] },
  ],
});
