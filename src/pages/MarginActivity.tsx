import { CopyLinkButton } from "../components/PageTools.tsx"
import { Link } from "react-router-dom"
import { MultiSeriesChart } from "../components/MultiSeriesChart.tsx"
import { AccountLink, Crumbs, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { networkNotice } from "../lib/charts.ts"
import { RANGE_IDS, type RangeId } from "../lib/esRange.ts"
import { formatDecimal, formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchMarginActivity } from "../lib/marginActivity.ts"
import { networkHasEs } from "../lib/network.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"
import { useUrlState } from "../hooks/useUrlState.ts"

export default function MarginActivity() {
  const { t } = useI18n()
  useTitle("Margin activity")
  const [range, setRange] = useUrlState<RangeId>("range", "1y", RANGE_IDS)
  const [assetId, setAssetId] = useUrlState<string>("asset", "")
  const query = useQuery(() => fetchMarginActivity(range, assetId || undefined), [range, assetId])
  const data = query.data
  const missingIndex = !networkHasEs()
  const selected = data?.selectedAssetId ?? ""
  const selectedSymbol = data?.selectedSymbol ?? ""
  const collSymbol = data?.collateralSymbol ?? "BTS"

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Open interest", to: "/open-interest" }, { label: "Margin activity" }]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{t("Margin activity")}</h1>
            <CopyLinkButton iconOnly />
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            {t("Daily borrow and repay activity from call order updates. A positive debt change is a borrow; a negative change is a repay. Updates that only change collateral are counted separately.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {RANGE_IDS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setRange(item)}
              className={`h-8 rounded-md border px-2.5 text-xs font-medium ${range === item ? "border-link bg-tint text-link" : "border-line text-ink"}`}
            >
              {item === "all" ? t("All") : t(item.toUpperCase())}
            </button>
          ))}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">{t("Smart asset")}</span>
            <select
              value={selected}
              aria-label={t("Smart asset")}
              onChange={(event) => setAssetId(event.target.value)}
              className="h-8 rounded-lg border border-line bg-card px-2 text-sm text-ink"
              disabled={!data?.assets.length}
            >
              {(data?.assets ?? []).map((row) => (
                <option key={row.id} value={row.id}>{row.symbol}</option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {missingIndex ? <div className="mt-4"><ErrorBox message={t(networkNotice)} /></div> : null}
      {query.error && networkHasEs() ? <div className="mt-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("Call order updates")} value={data ? formatInt(data.totalUpdates) : "—"} />
        <Stat label={t("Borrows")} value={data ? formatInt(data.borrowCount) : "—"} />
        <Stat label={t("Repays")} value={data ? formatInt(data.repayCount) : "—"} />
        <Stat label={t("Collateral-only updates")} value={data ? formatInt(data.collateralOnly) : "—"} />
      </div>
      <p className="mt-3 text-sm text-muted">
        {t("Amounts use each asset's on-chain precision. Network-wide totals are operation counts, because raw amounts are not comparable across assets.")}
        {data?.bucket === "month" ? ` ${t("The All range is grouped by month.")}` : ""}
      </p>
      {query.loading && !data ? <div className="mt-4"><LoadingBlock lines={8} /></div> : null}
      {data ? (
        <>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <Panel title={t("Daily borrow and repay counts")}>
              <MultiSeriesChart
                integer
                empty="No margin activity in this range."
                series={[
                  { id: "borrow", label: "Borrows", points: data.counts.map((point) => ({ date: point.date, value: point.borrow })), digits: 0 },
                  { id: "repay", label: "Repays", points: data.counts.map((point) => ({ date: point.date, value: point.repay })), digits: 0 },
                  { id: "zero", label: "Collateral-only updates", points: data.counts.map((point) => ({ date: point.date, value: point.collateralOnly })), digits: 0 },
                ]}
              />
            </Panel>
            <Panel title={t("Daily borrow and repay amounts")} extra={<span className="text-xs text-muted">{selectedSymbol}</span>}>
              <MultiSeriesChart
                empty="No margin activity in this range."
                series={[
                  { id: "borrowAmt", label: "Borrow amount", points: data.amounts.map((point) => ({ date: point.date, value: point.borrow })), unit: selectedSymbol, digits: Math.min(data.selectedPrecision, 4) },
                  { id: "repayAmt", label: "Repay amount", points: data.amounts.map((point) => ({ date: point.date, value: point.repay })), unit: selectedSymbol, digits: Math.min(data.selectedPrecision, 4) },
                ]}
              />
            </Panel>
          </div>
          <Panel className="mt-3" title={t("Daily collateral added and withdrawn")} extra={<span className="text-xs text-muted">{collSymbol}</span>}>
            <MultiSeriesChart
              empty="No margin activity in this range."
              series={[
                { id: "add", label: "Collateral added", points: data.amounts.map((point) => ({ date: point.date, value: point.collateralAdded })), unit: collSymbol, digits: 2 },
                { id: "sub", label: "Collateral withdrawn", points: data.amounts.map((point) => ({ date: point.date, value: point.collateralWithdrawn })), unit: collSymbol, digits: 2 },
              ]}
            />
          </Panel>
          <Panel className="mt-4" title={t("Activity by smart asset")}>
            {data.assets.length ? (
              <TableScroll>
                <table className="w-full min-w-[720px] text-start text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">{t("Asset")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Call order updates")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Borrow count")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Repay count")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Borrow amount")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Repay amount")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.assets.map((row) => (
                      <tr key={row.id} className={`hover:bg-row ${row.id === selected ? "bg-tint/60" : ""}`}>
                        <td className="px-4 py-3">
                          <button type="button" className={linkClass} onClick={() => setAssetId(row.id)}>{row.symbol}</button>
                          {" "}
                          <Link to={`/asset/${row.symbol}`} className="text-xs text-muted hover:text-link">{row.id}</Link>
                        </td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.updates)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.borrowCount)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.repayCount)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.borrowAmount, Math.min(row.precision, 4))} {row.symbol}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.repayAmount, Math.min(row.precision, 4))} {row.symbol}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No margin activity in this range.")}</p>}
          </Panel>
          <Panel className="mt-4" title={t("Top margin movers")} extra={<span className="text-xs text-muted">{selectedSymbol}</span>}>
            {data.movers.length ? (
              <TableScroll>
                <table className="w-full min-w-[720px] text-start text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">#</th>
                      <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Call order updates")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Borrow count")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Repay count")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Borrow amount")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Repay amount")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.movers.map((row, index) => (
                      <tr key={row.id} className="hover:bg-row">
                        <td className="px-4 py-3 font-mono tabular-nums text-muted">{index + 1}</td>
                        <td className="px-4 py-3"><AccountLink id={row.id} className="max-w-full" /></td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.updates)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.borrowCount)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.repayCount)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.borrowAmount, Math.min(data.selectedPrecision, 4))} {selectedSymbol}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.repayAmount, Math.min(data.selectedPrecision, 4))} {selectedSymbol}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No margin activity in this range.")}</p>}
          </Panel>
          <p className="mt-4 text-sm text-muted">
            <Link to="/open-interest" className={linkClass}>{t("Open interest")}</Link>
            {" · "}
            {t("Per smart asset: total debt and collateral, median and debt-weighted collateral ratios, settlement funds, and feed vs DEX deviation. Position-level risk remains at Assets → Smart asset risk.")}
          </p>
        </>
      ) : null}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold text-ink">{value}</div>
    </div>
  )
}
