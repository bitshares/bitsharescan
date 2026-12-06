// Must stay first: swaps in an in-memory store when the browser blocks web storage (see the file).
import './lib/storageShim.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { loadNetworkState, persistNetworkState } from './lib/network.ts'
import './lib/theme.ts'
import { getLanguage } from './lib/locale.ts'
import { loadLocale } from './lib/i18n.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { BootDone } from './components/BootDone.tsx'

/** The translated first paint is nice to have, but never worth a blank page: give the locale chunk 1.5 s, then render anyway (the provider swaps strings in when it lands). */
const LOCALE_WAIT_MS = 1500

persistNetworkState(loadNetworkState())

void Promise.race([
  loadLocale(getLanguage()).catch(() => undefined),
  new Promise((resolve) => window.setTimeout(resolve, LOCALE_WAIT_MS)),
]).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary scope="app">
        <BootDone />
        <App />
      </ErrorBoundary>
    </StrictMode>,
  )
})

// Offline/fast-reload cache for the app shell and hashed build files (see sw.js). Production builds only;
// localStorage "bitscan.sw" = "off" unregisters it as a kill switch.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    let off = false
    try {
      off = localStorage.getItem("bitscan.sw") === "off"
    } catch {
      /* private mode */
    }
    if (off) {
      void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((reg) => void reg.unregister()))
      return
    }
    navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" }).catch(() => undefined)
  })
}
