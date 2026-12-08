import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Em desenvolvimento, encaminha /api para o backend (mesma origem, cookie funciona).
    proxy: { "/api": "http://localhost:3000" },
  },
});
