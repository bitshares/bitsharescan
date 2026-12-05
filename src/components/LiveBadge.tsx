import { useI18n } from "../lib/i18n.tsx"
import type { LiveStatus } from "../lib/live.ts"

/** Small status pill matching the Pending page live indicator. */
export function LiveBadge({ status }: { status: LiveStatus }) {
  const { t } = useI18n()
  const label =
    status === "live" ? t("Live") : status === "connecting" ? t("Connecting…") : status === "closed" ? t("Polling") : t("Polling")
  const tone =
    status === "live"
      ? "bg-emerald-50 text-success"
      : status === "connecting"
        ? "bg-amber-50 text-amber-700"
        : "bg-canvas text-muted"
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${tone}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${status === "live" ? "animate-pulse bg-success" : "bg-current"}`} />
      {label}
    </span>
  )
}
