import { useQuery } from "../hooks/useQuery.ts"
import { fetchConcentration, TOP_STEPS } from "../lib/concentration.ts"
import { formatInt, formatRaw } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { ErrorBox } from "./widgets.tsx"

const pct = (value: number) => `${(value * 100).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}%`

/**
 * Top 1/10/50/100 share and HHI for one asset, on the Holders tab. Shares are of the indexed liquid balances; the
 * current supply is shown next to it so the gap is visible.
 */
export function HolderConcentration({ assetId, symbol, precision, supply }: { assetId: string; symbol: string; precision: number; supply: string | number }) {
  const { t } = useI18n()
  const query = useQuery(() => fetchConcentration(assetId), [assetId])
  const data = query.data
  if (query.error && !data) return <div className="border-b border-line p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div>
  if (!data) return <div className="border-b border-line px-4 py-6 text-sm text-muted">{t("Loading holder concentration…")}</div>
  if (!data.holders) return null
  const supplyNum = Number(supply)
  const coverage = supplyNum > 0 ? data.indexed / supplyNum : null
  const exchangeShare = data.topExchange[100] ?? 0
  // Segments of the indexed total: top 1, 2-10, 11-50, 51-100, everyone else.
  const cuts = [0, 1, 10, 50, 100].map((n) => (n === 0 ? 0 : data.top[n] ?? 0))
  const segments = [
    { label: "Top 1", value: cuts[1]! - cuts[0]!, color: "#d97706" },
    { label: "2–10", value: cuts[2]! - cuts[1]!, color: "#0784c3" },
    { label: "11–50", value: cuts[3]! - cuts[2]!, color: "#00a186" },
    { label: "51–100", value: cuts[4]! - cuts[3]!, color: "#7c3aed" },
    { label: "Others", value: Math.max(0, 1 - cuts[4]!), color: "#9ca3af" },
  ]
  return (
    <div className="border-b border-line px-4 py-4" data-holder-concentration="">
      <div className="mb-3 text-sm font-semibold text-ink">{t("Holder concentration")}</div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {TOP_STEPS.map((step) => (
          <div key={step} className="rounded-xl border border-line bg-card px-3 py-2.5">
            <div className="text-[11px] uppercase tracking-wide text-muted">{t("Top {n}", { n: step })}</div>
            <div className="mt-1 text-lg font-semibold text-ink">{pct(data.top[step] ?? 0)}</div>
            {supplyNum > 0 ? <div className="text-xs text-muted">{t("{p} of supply", { p: pct(((data.top[step] ?? 0) * data.indexed) / supplyNum) })}</div> : null}
          </div>
        ))}
        <div className="rounded-xl border border-line bg-card px-3 py-2.5">
          <div className="text-[11px] uppercase tracking-wide text-muted">HHI</div>
          <div className="mt-1 text-lg font-semibold text-ink">{formatInt(Math.round(data.hhi))}</div>
          <div className="text-xs text-muted">{t("Like {n} equal holders", { n: formatInt(Math.round(data.effectiveHolders)) })}</div>
        </div>
        <div className="rounded-xl border border-line bg-card px-3 py-2.5">
          <div className="text-[11px] uppercase tracking-wide text-muted">{t("Top 100 in exchanges")}</div>
          <div className="mt-1 text-lg font-semibold text-ink">{pct(exchangeShare)}</div>
          <div className="text-xs text-muted">{t("of indexed balances")}</div>
        </div>
      </div>
      <div className="mt-3 flex h-3 w-full overflow-hidden rounded-md bg-canvas" role="img" aria-label={t("Holder concentration")}>
        {segments.map((segment) => (
          <div key={segment.label} title={`${segment.label}: ${pct(segment.value)}`} style={{ width: `${segment.value * 100}%`, background: segment.color }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {segments.map((segment) => (
          <li key={segment.label} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: segment.color }} />
            {t(segment.label)} {pct(segment.value)}
          </li>
        ))}
      </ul>
      <p className="mt-3 max-w-4xl text-xs text-muted">
        {t("Shares are of the indexed liquid balances: {indexed} {symbol} across {holders} holders with a non-zero balance. The current supply is {supply} {symbol}, so the index covers {coverage} of it; the rest sits in open orders, locks, collateral, pools and other places that are not account balances. Exchange tags use the curated wallet list, so exchange holdings may be understated.", {
          indexed: formatRaw(String(Math.round(data.indexed)), precision),
          symbol,
          holders: formatInt(data.holders),
          supply: formatRaw(supply, precision),
          coverage: coverage == null ? "—" : pct(coverage),
        })}
      </p>
    </div>
  )
}
