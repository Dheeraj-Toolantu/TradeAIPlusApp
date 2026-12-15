import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const stub = (name: string) => fileURLToPath(new URL(`./src/engine/node-stubs/${name}.ts`, import.meta.url));

export default defineConfig({
  plugins: [react()],
  // The engine (../server/src) reads its settings from process.env. Vite would turn that into an empty
  // object at build time; point it at the app's live settings object instead (filled by src/engine/env.ts).
  define: { "process.env": "globalThis.__tradeaiEnv" },
  // The Android app runs the server's engine (../server/src) on the phone: Node built-ins it imports
  // (only the Groww token file cache, switched off in the app) resolve to small browser stubs.
  resolve: { alias: { "node:fs": stub("fs"), "node:os": stub("os"), "node:path": stub("path") } },
  server: { host: true, port: 5173, proxy: { "/api": { target: "http://localhost:4000", ws: true } }, fs: { allow: [".."] } },
  build: { chunkSizeWarningLimit: 1500 },
});
