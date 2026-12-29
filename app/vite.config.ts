import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist/public", emptyOutDir: true },
  // changeOrigin: false — Host остаётся как в браузере: сервер сверяет его с Origin и иначе отвергает любой POST, в том числе вход.
  server: { proxy: { "/api": { target: "http://127.0.0.1:3100", changeOrigin: false } } },
});
