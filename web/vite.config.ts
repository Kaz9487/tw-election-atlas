import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" so the built site works from any folder or static host.
// Articles are separate pages next to the map (same folder, so the data
// paths stay "./data/...").
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: {
    rollupOptions: {
      input: { main: "index.html", bluewhite: "2026-bluewhite.html" },
    },
  },
});
