import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Cross-origin isolation gives bots precise performance.now() for CPU bucket accounting (design §5.6).
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [react()],
  worker: { format: "es" },
  server: { headers: isolation },
  preview: { headers: isolation },
});
