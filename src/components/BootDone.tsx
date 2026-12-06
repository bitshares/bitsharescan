import { useEffect } from "react"
import { stripReloadParam } from "../lib/recovery.ts"

declare global {
  interface Window {
    /** Set by the inline boot script in index.html. */
    __bitscanBoot?: { mounted: () => void }
  }
}

/** Tells the boot watchdog in index.html that the app drew something, and tidies the cache-busting query. */
export function BootDone() {
  useEffect(() => {
    window.__bitscanBoot?.mounted()
    stripReloadParam()
  }, [])
  return null
}
