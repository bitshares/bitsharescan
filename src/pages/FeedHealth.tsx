import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { FeedDexCompare } from "../components/FeedDexCompare.tsx"
import { FormatTime } from "../components/Now.tsx"
import { PageTools } from "../components/PageTools.tsx"
import { CardValue, Crumbs, Empty, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useUrlState } from "../hooks/useUrlState.ts"
import type { FeedWindow } from "../lib/history.ts"
import { formatDuration, formatInt, timeAgo } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchFeedDexPrices, fetchFeedHealth, formatDeviation, relativeDeviation, sortFeedRows, summarizeFeedRows, type FeedHealthRow } from "../lib/smartcoinOverview.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

const PRIORITY = ["CNY", "RUBLE", "HONEST.USD", "HONEST.BTC", "HONEST.CNY", "HONEST.XAU", "HONEST.XAG"]
const WINDOWS: FeedWindow[] = ["1d", "7d", "30d", "1y"]

function pickDefault(rows: FeedHealthRow[]): string {
  const bySymbol = new Map(rows.map((row) => [row.assetSymbol, row]))
  for (const symbol of PRIORITY) {
    const row = bySymbol.get(symbol)
    if (row && !row.globallySettled) return row.assetId
  }
  const live = rows.find((row) => !row.globallySettled && row.dexPrice != null)
  return (live ?? rows[0])?.assetId ?? ""
}

export default function FeedHealth() {
  const { t } = useI18n()
  useTitle("Feed health")
  const query = useQuery(() => fetchFeedHealth(), [])
  const [requested, setRequested] = useUrlState<string>("asset", "")
  const [range, setRange] = useUrlState<FeedWindow>("range", "30d", WINDOWS)
  // DEX prices arrive one ticker at a time after the table is already on screen.
  const [dex, setDex] = useState<{ prices: Map<string, number | null>; done: number; total: number; finished: boolean }>({ prices: new Map(), done: 0, total: 0, finished: false })
  const baseRows = query.data?.rows
  useEffect(() => {
    if (!baseRows) return
    let cancelled = false
    const prices = new Map<string, number | null>()
    void Promise.resolve().then(() => {
      if (!cancelled) setDex({ prices, done: 0, total: baseRows.filter((row) => row.tradable).length, finished: false })
    })
    let timer = 0
    const flush = (done: number, total: number, finished: boolean) => {
      if (!cancelled) setDex({ prices: new Map(prices), done, total, finished })
    }
    let last = { done: 0, total: 0 }
    void fetchFeedDexPrices(baseRows, PRIORITY, (assetId, price, done, total) => {
      prices.set(assetId, price)
      last = { done, total }
      if (!timer) {
        timer = window.setTimeout(() => {
          timer = 0
          flush(last.done, last.total, false)
        }, 250)
      }
    }).finally(() => {
      window.clearTimeout(timer)
      timer = 0
      flush(last.total, last.total, true)
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [baseRows])
  const rows = useMemo(() => {
    if (!baseRows) return []
    const merged = baseRows.map((row) => {
      const dexPrice = dex.prices.get(row.assetId) ?? null
      return dexPrice == null ? row : { ...row, dexPrice, deviation: relativeDeviation(row.feedPrice, dexPrice) }
    })
    // Keep the first order while prices are still arriving so rows do not jump; re-rank once they are all in.
    if (dex.finished) sortFeedRows(merged)
    return merged
  }, [baseRows, dex])
  const summary = baseRows ? summarizeFeedRows(rows, query.data?.bitassets ?? rows.length, query.data?.failedSymbols) : null
  const dexPending = Boolean(baseRows) && !dex.finished
  const selectedId = (() => {
    if (!rows.length) return ""
    if (requested) {
      const match = rows.find((row) => row.assetId === requested || row.assetSymbol === requested)
      if (match) return match.assetId
    }
    return pickDefault(rows)
  })()
  const selected = rows.find((row) => row.assetId === selectedId) ?? null

  function setAsset(assetId: string) {
    const row = rows.find((item) => item.assetId === assetId)
    if (row) setRequested(row.assetSymbol)
  }

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets", to: "/assets" }, { label: "Feed health" }]} />
      <h1 className="text-2xl font-semibold">{t("Feed health")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Current price-feed status for smart assets: stale feeds, too few publishers, and feed vs DEX deviation. The table is a live snapshot. The chart below overlays recent median settlement prices with DEX closes and the CER.")}
      </p>
      <PageTools
        className="mb-3"
        csv={rows.length ? { name: "feed-health", rows: () => [
          ["asset", "backing", "feed", "dex", "deviation", "published", "publishers", "minimum", "stale", "settled"],
          ...rows.map((row) => [row.assetSymbol, row.backingSymbol, row.feedPrice, row.dexPrice, row.deviation, row.published, row.feedCount, row.minimumFeeds, row.stale ? "yes" : "", row.globallySettled ? "global" : row.individuallySettled ? "individual" : ""]),
        ] } : null}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label={t("Smart assets")} value={<CardValue loading={query.loading} onRetry={query.reload} value={summary ? formatInt(summary.bitassets) : null} />} />
        <Mini label={t("Stale feeds")} value={<CardValue loading={query.loading} onRetry={query.reload} value={summary ? formatInt(summary.stale) : null} />} />
        <Mini label={t("Short publishers")} value={<CardValue loading={query.loading} onRetry={query.reload} value={summary ? formatInt(summary.shortFeeds) : null} />} />
        <Mini label={t("≥5% vs DEX")} value={<CardValue loading={query.loading || (dexPending && summary?.highDeviation === 0)} onRetry={query.reload} value={summary ? formatInt(summary.highDeviation) : null} />} note={dexPending && dex.total ? t("DEX prices {done}/{total}", { done: dex.done, total: dex.total }) : undefined} />
      </div>
      <Panel title={t("Feed vs DEX")}>
        {query.loading && !query.data ? <LoadingBlock lines={4} onRetry={query.reload} /> : null}
        {query.error && !query.data ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {selected ? (
          <ComparePanel
            row={selected}
            range={range}
            rows={rows}
            onAsset={setAsset}
            onRange={setRange}
          />
        ) : query.data ? <p className="px-4 py-6 text-sm text-muted">{t("No smart assets found.")}</p> : null}
      </Panel>
      <Panel title={t("Publishers")} className="mt-4">
        {query.loading && !query.data ? <LoadingBlock lines={6} onRetry={query.reload} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !rows.length ? <Empty title={t("No smart assets found.")} /> : null}
        {rows.length ? (
          <TableScroll>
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
                  <tr key={row.assetId} className={`hover:bg-row ${row.assetId === selectedId ? "bg-row" : ""}`}>
                    <td className="px-4 py-2.5">
                      <Link className={linkClass} to={`/asset/${row.assetSymbol}?tab=feeds`}>{row.assetSymbol}</Link>
                      {" "}
                      <button type="button" className="text-[11px] text-link" onClick={() => setAsset(row.assetId)}>{t("Compare feed")}</button>
                      <div className="text-[11px] text-muted">{t("backed by {asset}", { asset: row.backingSymbol || "—" })}</div>
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{row.feedPrice == null ? "—" : row.feedPrice.toPrecision(6)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{row.dexPrice == null ? (dexPending && row.tradable ? <span className="animate-pulse text-muted">…</span> : "—") : row.dexPrice.toPrecision(6)}</td>
                    <td className={`px-4 py-2.5 text-end font-mono tabular-nums ${row.deviation != null && row.deviation >= 0.05 ? "text-danger" : ""}`}>
                      {row.deviation == null && dexPending && row.tradable ? <span className="animate-pulse text-muted">…</span> : formatDeviation(row.deviation)}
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
          </TableScroll>
        ) : null}
      </Panel>
    </div>
  )
}

function ComparePanel({
  row,
  rows,
  range,
  onAsset,
  onRange,
}: {
  row: FeedHealthRow
  rows: FeedHealthRow[]
  range: FeedWindow
  onAsset: (id: string) => void
  onRange: (value: FeedWindow) => void
}) {
  const { t } = useI18n()
  const backingId = row.backingId
  const preferred = rows.filter((item) => PRIORITY.includes(item.assetSymbol) || item.assetId === row.assetId)
  const choices = preferred.length ? preferred : rows.slice(0, 8)
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <label className="text-xs text-muted">
          {t("Asset")}
          <select
            className="ms-2 rounded-md border border-line bg-card px-2 py-1 text-sm text-ink"
            value={row.assetId}
            onChange={(event) => onAsset(event.target.value)}
          >
            {choices.map((item) => (
              <option key={item.assetId} value={item.assetId}>
                {item.assetSymbol}{item.globallySettled ? ` (${t("Global settlement")})` : ""}
              </option>
            ))}
            {rows.some((item) => !choices.includes(item)) ? (
              <optgroup label={t("All")}>
                {rows.filter((item) => !choices.includes(item)).map((item) => (
                  <option key={item.assetId} value={item.assetId}>
                    {item.assetSymbol}{item.globallySettled ? ` (${t("Global settlement")})` : ""}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        <p className="text-xs text-muted">
          {t("Choose an active smart asset to compare its median settlement price with the DEX and CER over time. Prefer assets that still have a live feed, such as CNY, RUBLE and HONEST.*")}
        </p>
      </div>
      {backingId ? (
        <FeedDexCompare
          assetId={row.assetId}
          backingId={backingId}
          range={range}
          onRange={onRange}
          globallySettled={row.globallySettled}
        />
      ) : <p className="px-4 py-6 text-sm text-muted">{t("No data")}</p>}
    </div>
  )
}

function Mini({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {note ? <div className="text-[11px] text-muted">{note}</div> : null}
    </div>
  )
}

function Badge({ children, tone }: { children: string; tone: "bad" | "warn" }) {
  const cls = tone === "bad" ? "bg-red-100 text-danger" : "bg-amber-50 text-amber-800"
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>{children}</span>
}
