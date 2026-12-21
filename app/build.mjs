// Сборка служб в два файла без node_modules: dist/web.js и dist/worker.js (их запускает systemd, тикет 16).
import { execSync } from "node:child_process";
import fs from "node:fs";
import { build } from "esbuild";

const buildId =
  process.env.BUILD_ID ??
  (() => {
    try {
      return execSync("git rev-parse --short HEAD").toString().trim();
    } catch {
      return "local";
    }
  })();

await build({
  entryPoints: { web: "src/web.ts", worker: "src/worker.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  // Fastify и его плагины — CommonJS: даём им require внутри ESM.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
});
fs.writeFileSync("dist/package.json", JSON.stringify({ type: "module" }) + "\n");
fs.writeFileSync("dist/BUILD_ID", buildId + "\n");
console.log(`build ${buildId}`);
