import { Link } from "react-router-dom"
import { FormatTime } from "../components/Now.tsx"
import { Crumbs, Empty, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { formatDuration, formatInt, timeAgo } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchFeedHealth, formatDeviation } from "../lib/smartcoinOverview.ts"
import { linkClass } from "../lib/utils.ts"

export default function FeedHealth() {
  const { t } = useI18n()
  useTitle("Feed health")
  const query = useQuery(() => fetchFeedHealth(), [])
  const rows = query.data?.rows ?? []
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets", to: "/assets" }, { label: "Feed health" }]} />
      <h1 className="text-2xl font-semibold">{t("Feed health")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Current price-feed status for smart assets: stale feeds, too few publishers, and feed vs DEX deviation. Trend history is not stored; this page is a live snapshot.")}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label={t("Smart assets")} value={query.data ? formatInt(query.data.bitassets) : "—"} />
        <Mini label={t("Stale feeds")} value={query.data ? formatInt(query.data.stale) : "—"} />
        <Mini label={t("Short publishers")} value={query.data ? formatInt(query.data.shortFeeds) : "—"} />
        <Mini label={t("≥5% vs DEX")} value={query.data ? formatInt(query.data.highDeviation) : "—"} />
      </div>
      <Panel title={t("Publishers")}>
        {query.loading ? <LoadingBlock lines={6} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !rows.length ? <Empty title={t("No smart assets found.")} /> : null}
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Asset")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Feed")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("DEX")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Deviation")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Published")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Publishers")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Flags")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((row) => (
                  <tr key={row.assetId} className="hover:bg-row">
                    <td className="px-4 py-2.5">
                      <Link className={linkClass} to={`/asset/${row.assetSymbol}?tab=feeds`}>{row.assetSymbol}</Link>
                      <div className="text-[11px] text-muted">{t("backed by {asset}", { asset: row.backingSymbol || "—" })}</div>
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{row.feedPrice == null ? "—" : row.feedPrice.toPrecision(6)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{row.dexPrice == null ? "—" : row.dexPrice.toPrecision(6)}</td>
                    <td className={`px-4 py-2.5 text-end font-mono tabular-nums ${row.deviation != null && row.deviation >= 0.05 ? "text-danger" : ""}`}>
                      {formatDeviation(row.deviation)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted text-xs">
                      {row.published ? <FormatTime time={row.published} /> : "—"}
                      <div className="text-[11px]">
                        {row.published ? timeAgo(row.published) : ""}
                        {row.lifetimeSec ? ` · ${t("life {life}", { life: formatDuration(row.lifetimeSec) })}` : ""}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{row.feedCount}/{row.minimumFeeds}</td>
                    <td className="px-4 py-2.5 space-x-1">
                      {row.stale ? <Badge tone="bad">{t("Stale")}</Badge> : null}
                      {row.shortFeeds ? <Badge tone="warn">{t("Short")}</Badge> : null}
                      {row.globallySettled ? <Badge tone="bad">{t("Global settlement")}</Badge> : null}
                      {row.individuallySettled ? <Badge tone="warn">{t("Individual settlement")}</Badge> : null}
                      {!row.stale && !row.shortFeeds && !row.globallySettled && !row.individuallySettled ? <span className="text-xs text-muted">—</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

function Badge({ children, tone }: { children: string; tone: "bad" | "warn" }) {
  const cls = tone === "bad" ? "bg-red-100 text-danger" : "bg-amber-50 text-amber-800"
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>{children}</span>
}
