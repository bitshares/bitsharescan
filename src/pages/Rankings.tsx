import { Link } from "react-router-dom"
import { PageTools } from "../components/PageTools.tsx"
import { AccountLink, Crumbs, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useUrlState } from "../hooks/useUrlState.ts"
import { networkNotice } from "../lib/charts.ts"
import { compactNumber, formatCount, formatTime, fullNumber } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { accountLabel } from "../lib/directory.ts"
import { networkHasEs } from "../lib/network.ts"
import {
  RANKING_WINDOWS,
  fetchRanking,
  type RankingKind,
  type RankingResult,
  type RankingSort,
  type RankingWindow,
} from "../lib/rankings.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

const SORTS = ["count", "value"] as const

export default function Rankings() {
  const { t } = useI18n()
  useTitle("Rankings")
  // Window and sort order live in the URL: #/rankings?range=7d&trades=value&sends=value
  const [win, setWin] = useUrlState<RankingWindow>("range", "30d", RANKING_WINDOWS)
  const [tradeSort, setTradeSort] = useUrlState<RankingSort>("trades", "count", SORTS)
  const [sendSort, setSendSort] = useUrlState<RankingSort>("sends", "count", SORTS)
  const missingIndex = !networkHasEs()
  const fees = useQuery(() => fetchRanking("fees", win, "value"), [win])
  const traders = useQuery(() => fetchRanking("traders", win, tradeSort), [win, tradeSort])
  const senders = useQuery(() => fetchRanking("transfers", win, sendSort), [win, sendSort])
  const range = fees.data ?? traders.data ?? senders.data

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Rankings" }]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Rankings")}</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            {t("The accounts that pay the most fees, make the most fills and send the most transfers over a rolling window ending now.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PageTools csv={{ name: `rankings-${win}`, rows: () => [
            ["board", "rank", "account", "count", "value", "maker_share"],
            ...([["fees", fees.data], ["traders", traders.data], ["transfers", senders.data]] as const).flatMap(([name, data]) =>
              (data?.rows ?? []).map((row, index) => [name, index + 1, accountLabel(row.id), row.count, row.value, row.makerShare ?? ""])),
          ] }} />
          {RANKING_WINDOWS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setWin(item)}
              className={`h-8 rounded-md border px-2.5 text-xs font-medium ${win === item ? "border-link bg-tint text-link" : "border-line text-ink"}`}
            >
              {t(item.toUpperCase())}
            </button>
          ))}
        </div>
      </div>
      {missingIndex ? <div className="mt-4"><ErrorBox message={t(networkNotice)} /></div> : null}
      {range ? (
        <p className="mt-3 text-sm text-muted">
          {t("From {start} to {end}.", { start: formatTime(range.start), end: formatTime(range.end) })}
        </p>
      ) : null}
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <RankPanel
          title={t("Top fee payers")}
          note={t("Network fees paid in BTS, summed once per operation (virtual operations excluded). Fees paid in other assets are not counted.")}
          query={fees}
          kind="fees"
          countLabel={t("Operations")}
          valueLabel={t("Fees (BTS)")}
          missing={missingIndex}
        />
        <RankPanel
          title={t("Top traders")}
          note={t("Fills received by the account's own orders. BTS volume counts only fills with BTS on one side.")}
          query={traders}
          kind="traders"
          countLabel={t("Fills")}
          valueLabel={t("BTS volume")}
          sort={tradeSort}
          onSort={setTradeSort}
          missing={missingIndex}
        />
      </div>
      <RankPanel
        className="mt-4"
        title={t("Top transfer senders")}
        note={t("Transfers sent, counted once per operation. BTS volume counts only transfers of BTS itself.")}
        query={senders}
        kind="transfers"
        countLabel={t("Transfers")}
        valueLabel={t("BTS sent")}
        sort={sendSort}
        onSort={setSendSort}
        missing={missingIndex}
      />
      <p className="mt-4 text-sm text-muted">
        <Link to="/charts" className={linkClass}>{t("Charts")}</Link>
        {" · "}
        <Link to="/orders" className={linkClass}>{t("Open orders")}</Link>
      </p>
    </div>
  )
}

type Query = { data: RankingResult | null; error: string | null; loading: boolean; reload: () => void }

function RankPanel({
  title,
  note,
  query,
  kind,
  countLabel,
  valueLabel,
  sort,
  onSort,
  className,
  missing,
}: {
  title: string
  note: string
  query: Query
  kind: RankingKind
  countLabel: string
  valueLabel: string
  sort?: RankingSort
  onSort?: (next: RankingSort) => void
  className?: string
  missing: boolean
}) {
  const { t } = useI18n()
  const data = query.data
  const traders = kind === "traders"
  return (
    <Panel
      className={className}
      title={title}
      extra={onSort && sort ? (
        <div className="flex items-center gap-2">
          {([["count", countLabel], ["value", valueLabel]] as Array<[RankingSort, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onSort(id)}
              className={`h-8 rounded-md border px-2.5 text-xs font-medium ${sort === id ? "border-link bg-tint text-link" : "border-line text-ink"}`}
            >
              {t("By {metric}", { metric: label })}
            </button>
          ))}
        </div>
      ) : null}
    >
      <p className="border-b border-line px-4 py-2.5 text-xs text-muted">{note}</p>
      {query.error && !missing ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {query.loading && !data ? <div className="p-4"><LoadingBlock lines={6} onRetry={query.reload} /></div> : null}
      {data ? (
        data.rows.length ? (
          <TableScroll>
            <table className="w-full min-w-[420px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">#</th>
                  <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{countLabel}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{valueLabel}</th>
                  {traders ? <th className="px-4 py-2.5 text-end font-medium">{t("Maker share")}</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.rows.map((row, index) => (
                  <tr key={row.id} className="hover:bg-row">
                    <td className="px-4 py-3 font-mono tabular-nums text-muted">{index + 1}</td>
                    <td className="px-4 py-3"><AccountLink id={row.id} className="max-w-full" /></td>
                    <td className="px-4 py-3 text-end font-mono tabular-nums"><span title={fullNumber(row.count)}>{formatCount(row.count)}</span></td>
                    <td className="px-4 py-3 text-end font-mono tabular-nums">{row.value > 0 ? <span title={fullNumber(row.value)}>{compactNumber(row.value)}</span> : "—"}</td>
                    {traders ? (
                      <td className="px-4 py-3 text-end font-mono tabular-nums">
                        {row.makerShare == null ? "—" : `${(row.makerShare * 100).toFixed(row.makerShare >= 0.995 || row.makerShare === 0 ? 0 : 1)}%`}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No activity in this window.")}</p>
      ) : null}
    </Panel>
  )
}
