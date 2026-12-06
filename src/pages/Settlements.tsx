import { Link } from "react-router-dom"
import { FormatTime } from "../components/Now.tsx"
import { AccountLink, Crumbs, Empty, ErrorBox, IdLink, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { formatInt, formatRaw } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchSettlementQueue } from "../lib/smartcoinOverview.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

export default function Settlements() {
  const { t } = useI18n()
  useTitle("Force settlements")
  const query = useQuery(() => fetchSettlementQueue(), [])
  const rows = query.data?.rows ?? []
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets", to: "/assets" }, { label: "Force settlements" }]} />
      <h1 className="text-2xl font-semibold">{t("Force settlements")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Open force-settlement orders (1.4.x) across smart assets, earliest settlement first. Cap used is today's force_settled_volume versus the daily maximum (percent of supply).")}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label={t("Open orders")} value={query.data ? formatInt(rows.length) : "—"} />
        <Mini label={t("Assets with queue")} value={query.data ? formatInt(query.data.assetsWithQueue) : "—"} />
        <Mini label={t("Smart assets scanned")} value={query.data ? formatInt(query.data.bitassets) : "—"} />
        <Mini label={t("Failed lookups")} value={query.data ? formatInt(query.data.failedSymbols.length) : "—"} />
      </div>
      {query.data?.failedSymbols.length ? <p className="mb-3 text-xs text-muted">{t("Could not load settlements for: {list}", { list: query.data.failedSymbols.join(", ") })}</p> : null}
      <Panel title={t("Settlement queue")}>
        {query.loading ? <LoadingBlock lines={5} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !rows.length ? <Empty title={t("No open force settlements.")} /> : null}
        {rows.length ? (
          <TableScroll>
            <table className="w-full min-w-[960px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Settles")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Asset")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Owner")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Amount")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Settlement time")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Daily cap used")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((row) => (
                  <tr key={row.settleId} className="hover:bg-row">
                    <td className="px-4 py-2.5"><IdLink id={row.settleId} /></td>
                    <td className="px-4 py-2.5"><Link className={linkClass} to={`/asset/${row.assetSymbol}?tab=settlements`}>{row.assetSymbol}</Link></td>
                    <td className="px-4 py-2.5"><AccountLink id={row.owner} /></td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatRaw(row.amount, row.assetPrecision)} {row.assetSymbol}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted"><FormatTime time={row.settlementDate} /></td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                      {row.capUsed == null ? "—" : `${(row.capUsed * 100).toFixed(1)}%`}
                      <div className="text-[11px] text-muted">{formatRaw(row.forceSettledVolume, row.assetPrecision)} / {formatRaw(row.maxDailyVolume, row.assetPrecision)}</div>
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
