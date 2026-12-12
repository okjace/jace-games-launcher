import { defineConfig } from "vite";
import { resolve } from "node:path";

// Two pages: the launcher and the overlay. Small, plain builds (no framework).
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "es2021",
    outDir: "dist",
    rollupOptions: { input: { main: resolve(__dirname, "index.html"), overlay: resolve(__dirname, "overlay.html"), pins: resolve(__dirname, "pins.html") } },
  },
});
