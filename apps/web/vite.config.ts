import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const buildVersion =
  process.env.VITE_APP_VERSION ||
  process.env.GITHUB_SHA?.slice(0, 12) ||
  String(Date.now());
const builtAt = new Date().toISOString();
const isSameOrigin = process.env.VITE_SAME_ORIGIN === "true";
const apiOrigin = new URL(
  process.env.VITE_API_BASE || "https://mists-api.fubuki.me",
).origin;
const wsUrl = new URL(
  process.env.VITE_WS_BASE || "wss://mists-api.fubuki.me",
);
const wsOrigin = `${wsUrl.protocol}//${wsUrl.host}`;
const connectSrcTargets = isSameOrigin
  ? "https://*.gyara.workers.dev wss://*.gyara.workers.dev https://mists-beta.fubuki.me wss://mists-beta.fubuki.me"
  : `${apiOrigin} ${wsOrigin}`;

function emitVersionManifest(): Plugin {
  return {
    name: "emit-version-manifest",
    transformIndexHtml(html) {
      return html.replace(
        "https://mists-api.fubuki.me wss://mists-api.fubuki.me",
        connectSrcTargets,
      );
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ version: buildVersion, builtAt }, null, 2),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), emitVersionManifest()],
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
  },
  resolve: {
    alias: {
      "@som/wasm": path.resolve(__dirname, "../../packages/som-wasm-pkg"),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, "../..")],
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    assetsInlineLimit: 0,
  },
});
