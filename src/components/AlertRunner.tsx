import { useEffect, useSyncExternalStore } from "react"
import { getAlertSettings, notificationPermission, subscribeAlerts } from "../lib/alerts.ts"

export function useAlertSettings() {
  return useSyncExternalStore(subscribeAlerts, getAlertSettings, getAlertSettings)
}

/** Mounted once in the layout: loads and runs the polling engine only while alerts are on and allowed. */
export function AlertRunner() {
  const settings = useAlertSettings()
  const active = settings.enabled && (settings.watchlist || settings.largeTransfers) && notificationPermission() === "granted"
  useEffect(() => {
    if (!active) return
    let stop: (() => void) | null = null
    let cancelled = false
    void import("../lib/alertEngine.ts").then((mod) => {
      if (!cancelled) stop = mod.startAlertEngine()
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [active])
  return null
}
