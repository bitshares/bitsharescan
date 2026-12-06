import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { readFileSync } from "node:fs"
import { defineConfig, type Plugin } from "vite"

/** Emits sw.js with a per-build id so each deploy installs a fresh service worker and drops the old shell cache. */
function serviceWorker(): Plugin {
  return {
    name: "bitscan-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const id = `${Date.now().toString(36)}-${Object.keys(bundle).sort().join("|").length.toString(36)}`
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: readFileSync(new URL("./sw.js", import.meta.url), "utf8").replaceAll("__BUILD_ID__", id),
      })
    },
  }
}

// Hash routing plus a relative base so `dist/` can be hosted on any static server.
export default defineConfig({
  base: "./",
  build: {
    // Explicit floor instead of Vite's moving default: Firefox ESR 115 and up, Chrome 100, Safari 15.
    // The source uses no newer JS built-ins (checked: no findLast, structuredClone, Object.groupBy, withResolvers,
    // Set methods or top-level await), so this only pins syntax lowering.
    target: ["es2020", "chrome100", "firefox115", "safari15"],
    // Firefox before 115 has no <link rel=modulepreload>; keep the polyfill for them.
    modulePreload: { polyfill: true },
  },
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: { host: "0.0.0.0", port: 43123, strictPort: true },
  preview: { host: "0.0.0.0", port: 43123, strictPort: true },
})
