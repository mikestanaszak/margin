import { defineConfig, devices } from "@playwright/test";

// Drives the real web UI in Chromium, with the Tauri backend replaced by
// e2e/tauri-mock.js.
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://localhost:1420", trace: "off" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: {
    command: "pnpm exec vite",
    url: "http://localhost:1420",
    reuseExistingServer: !process.env.CI,
  },
});
