import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/target/**"] }
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    manifest: true,
    rolldownOptions: {
      input: {
        main: "index.html",
        capture: "capture.html",
      },
    },
  },
  test: {
    environment: "jsdom",
    // Keep raw preview CSS available to the rendered list regression tests.
    css: { include: [/preview\.css\?raw$/] },
    exclude: [...configDefaults.exclude, "**/.worktrees/**"],
    setupFiles: ["./src/test/setup.ts"],
    // Longer than the 5s Testing Library wait (src/test/setup.ts), so a slow
    // wait fails with its own assertion instead of a test timeout that leaves
    // the App mounted for the next test.
    testTimeout: 15000,
  },
});
