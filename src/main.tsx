import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { loadNetworkState, persistNetworkState } from './lib/network.ts'
import './lib/theme.ts'
import { getLanguage } from './lib/locale.ts'
import { loadLocale } from './lib/i18n.tsx'

persistNetworkState(loadNetworkState())

void loadLocale(getLanguage()).catch(() => undefined).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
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
