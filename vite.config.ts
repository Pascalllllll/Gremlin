import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Worklets and WASM are emitted as real files (never inlined) so AudioWorklet can load them from disk.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2022", assetsInlineLimit: 0 },
});
