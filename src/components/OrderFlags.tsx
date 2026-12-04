import type { ReactNode } from "react"
import { AssetLink } from "./widgets.tsx"
import { formatDuration } from "../lib/format.ts"
import { localeTag } from "../lib/locale.ts"
import { useI18n } from "../lib/i18n.tsx"

/** The take-profit action a limit order carries (limit_order_object.on_fill, action 0 = create_take_profit_order). */
export type TakeProfit = {
  feeAssetId: string
  spreadPercent: number
  sizePercent: number
  expirationSeconds: number
  repeat: boolean
}

export function takeProfitOf(onFill: unknown): TakeProfit | null {
  if (!Array.isArray(onFill)) return null
  for (const action of onFill) {
    if (!Array.isArray(action) || action[0] !== 0) continue
    const body = (action[1] ?? {}) as Record<string, unknown>
    return {
      feeAssetId: String(body.fee_asset_id ?? ""),
      spreadPercent: Number(body.spread_percent ?? 0),
      sizePercent: Number(body.size_percent ?? 0),
      expirationSeconds: Number(body.expiration_seconds ?? 0),
      repeat: Boolean(body.repeat),
    }
  }
  return null
}

/** Whole units when exact (formatDuration), else days with one decimal. */
function lifetimeText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—"
  if (seconds < 86400 || seconds % 60 === 0) return formatDuration(seconds)
  return new Intl.NumberFormat(localeTag(), { style: "unit", unit: "day", unitDisplay: "long", maximumFractionDigits: 1 }).format(seconds / 86400)
}

/** BitShares percentages: 10,000 = 100%. */
export function scalePercent(value: number): string {
  return `${(value / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`
}

export function TakeProfitText({ value }: { value: TakeProfit }) {
  const { t } = useI18n()
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span>{t("Spread {pct}", { pct: scalePercent(value.spreadPercent) })}</span>
      <span className="text-muted">·</span>
      <span>{t("Size {pct} of the fill", { pct: scalePercent(value.sizePercent) })}</span>
      <span className="text-muted">·</span>
      <span>{t("Expires {d} after placing", { d: lifetimeText(value.expirationSeconds) })}</span>
      <span className="text-muted">·</span>
      <span>{value.repeat ? t("Repeats") : t("Once")}</span>
      {value.feeAssetId ? (
        <>
          <span className="text-muted">·</span>
          <span className="inline-flex items-baseline gap-1">{t("Fee in")} <AssetLink id={value.feeAssetId} /></span>
        </>
      ) : null}
    </span>
  )
}

/** KeyValue rows for the take-profit and settlement flags of a live limit order. */
export function orderFlagRows(value: Record<string, unknown>, t: (text: string, vars?: Record<string, string | number>) => string): Array<{ label: string; value: ReactNode; hint?: string }> {
  const rows: Array<{ label: string; value: ReactNode; hint?: string }> = []
  const tp = takeProfitOf(value.on_fill)
  rows.push({
    label: "Take profit on fill",
    hint: "When this order fills, the chain places a reverse order at the fill price plus the spread (on_fill).",
    value: tp ? <TakeProfitText value={tp} /> : t("None"),
  })
  if (value.is_settled_debt === true) {
    rows.push({
      label: "Settlement order",
      hint: "Placed by the chain from an individual settlement fund (is_settled_debt). It sells the settled collateral for the debt asset.",
      value: <SettlementBadge />,
    })
  }
  return rows
}

export function SettlementBadge() {
  const { t } = useI18n()
  return <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800" title={t("Placed by the chain from an individual settlement fund (is_settled_debt). It sells the settled collateral for the debt asset.")}>{t("Settlement order")}</span>
}

export function TakeProfitBadge({ value }: { value: TakeProfit }) {
  const { t } = useI18n()
  return (
    <span className="rounded-full bg-chip px-1.5 py-0.5 text-[10px] font-medium text-link" title={`${t("Take profit on fill")}: ${t("Spread {pct}", { pct: scalePercent(value.spreadPercent) })}${value.repeat ? ` · ${t("Repeats")}` : ""}`}>
      {t("TP {pct}", { pct: scalePercent(value.spreadPercent) })}
    </span>
  )
}

