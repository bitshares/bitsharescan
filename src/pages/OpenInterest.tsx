import { Link } from "react-router-dom"
import { Crumbs, Empty, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { formatCollateralRatio } from "../lib/assetPage.ts"
import { formatInt, formatRaw } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchOpenInterest, formatDeviation } from "../lib/smartcoinOverview.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

export default function OpenInterest() {
  const { t } = useI18n()
  useTitle("Open interest")
  const query = useQuery(() => fetchOpenInterest(), [])
  const rows = (query.data?.rows ?? []).filter((row) => row.totalDebt > 0n || row.globallySettled || row.individuallySettled)
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets", to: "/assets" }, { label: "Open interest" }]} />
      <h1 className="text-2xl font-semibold">{t("Open interest")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Per smart asset: total debt and collateral, median and debt-weighted collateral ratios, settlement funds, and feed vs DEX deviation. Position-level risk remains at Assets → Smart asset risk.")}
        {" "}
        <Link className={linkClass} to="/margin-activity">{t("Margin activity")}</Link>
        {": "}
        {t("Daily borrow and repay from call order updates.")}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label={t("Smart assets")} value={query.data ? formatInt(query.data.bitassets) : "—"} />
        <Mini label={t("With open debt")} value={query.data ? formatInt(query.data.withDebt) : "—"} />
        <Mini label={t("Shown")} value={query.data ? formatInt(rows.length) : "—"} />
        <Mini label={t("Failed lookups")} value={query.data ? formatInt(query.data.failedSymbols.length) : "—"} />
      </div>
      <Panel title={t("By asset")}>
        {query.loading ? <LoadingBlock lines={6} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !rows.length ? <Empty title={t("No open call positions.")} /> : null}
        {rows.length ? (
          <TableScroll>
            <table className="w-full min-w-[1100px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Asset")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Positions")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Debt")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Collateral")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Median CR")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Weighted CR")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Settlement fund")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Feed vs DEX")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((row) => (
                  <tr key={row.assetId} className="hover:bg-row">
                    <td className="px-4 py-2.5">
                      <Link className={linkClass} to={`/asset/${row.assetSymbol}?tab=positions`}>{row.assetSymbol}</Link>
                      {row.truncated ? <div className="text-[11px] text-amber-800">{t("Call list truncated")}</div> : null}
                      {row.globallySettled ? <div className="text-[11px] text-danger">{t("Global settlement")}</div> : null}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.positions)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatRaw(row.totalDebt, row.assetPrecision)} {row.assetSymbol}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatRaw(row.totalCollateral, row.collateralPrecision)} {row.collateralSymbol}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatCollateralRatio(row.medianRatio)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatCollateralRatio(row.weightedRatio)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums text-xs">
                      <div>{formatRaw(row.settlementFund, row.collateralPrecision)} {row.collateralSymbol}</div>
                      {row.individualFund > 0n ? <div className="text-muted">{t("Individual")} {formatRaw(row.individualFund, row.collateralPrecision)}</div> : null}
                    </td>
                    <td className={`px-4 py-2.5 text-end font-mono tabular-nums ${row.deviation != null && row.deviation >= 0.05 ? "text-danger" : ""}`}>
                      {formatDeviation(row.deviation)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : null}
      </Panel>
    </div>
  )
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  )
}
