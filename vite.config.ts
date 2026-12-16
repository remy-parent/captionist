import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The front end lives in web/. In dev (`npm run dev:web`), /api is proxied to the local server.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:4173", changeOrigin: true } },
  },
});
