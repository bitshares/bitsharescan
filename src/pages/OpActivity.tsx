import { CopyLinkButton } from "../components/PageTools.tsx"
import { Link } from "react-router-dom"
import { MultiSeriesChart, type ChartSeries } from "../components/MultiSeriesChart.tsx"
import { TimeAgo } from "../components/Now.tsx"
import { AccountLink, Crumbs, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { networkNotice } from "../lib/charts.ts"
import { RANGE_IDS, type RangeId } from "../lib/esRange.ts"
import { formatDecimal, formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { networkHasEs } from "../lib/network.ts"
import { fetchOpActivity, type OpDay } from "../lib/opActivity.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"
import { useUrlState } from "../hooks/useUrlState.ts"

const sum = (days: OpDay[], pick: (day: OpDay) => number) => days.reduce((total, day) => total + pick(day), 0)
const series = (days: OpDay[], id: string, label: string, pick: (day: OpDay) => number, unit?: string, digits = 0): ChartSeries => ({
  id,
  label,
  points: days.map((day) => ({ date: day.date, value: pick(day) })),
  unit,
  digits,
})

export default function OpActivity() {
  const { t } = useI18n()
  useTitle("Operation activity")
  const [range, setRange] = useUrlState<RangeId>("range", "1y", RANGE_IDS)
  const query = useQuery(() => fetchOpActivity(range), [range])
  const data = query.data
  const days = data?.days ?? []
  const core = data?.coreSymbol ?? "BTS"
  const tablesNote = data?.range === "all" ? t("Tables use the past year.") : ""

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Charts", to: "/charts" }, { label: "Operation activity" }]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{t("Operation activity")}</h1>
            <CopyLinkButton iconOnly />
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            {t("Network-wide daily activity for vesting withdrawals, limit order updates, proposals, asset burns, and price feed publishing. Each operation is counted once, under its fee payer.")}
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
        </div>
      </div>
      {!networkHasEs() ? <div className="mt-4"><ErrorBox message={t(networkNotice)} /></div> : null}
      {query.error && networkHasEs() ? <div className="mt-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label={t("Vesting withdrawals")} value={data ? formatInt(sum(days, (d) => d.vesting)) : "—"} />
        <Stat label={t("Limit order updates")} value={data ? formatInt(sum(days, (d) => d.orderUpdates)) : "—"} />
        <Stat label={t("Proposals created")} value={data ? formatInt(sum(days, (d) => d.proposalsCreated)) : "—"} />
        <Stat label={t("Asset burns")} value={data ? formatInt(sum(days, (d) => d.burns)) : "—"} />
        <Stat label={t("Price feeds published")} value={data ? formatInt(sum(days, (d) => d.feeds)) : "—"} />
      </div>
      <p className="mt-3 text-sm text-muted">
        {t("Unique account counts are per day, or per month in the All range.")}
      </p>
      {query.loading && !data ? <div className="mt-4"><LoadingBlock lines={8} /></div> : null}
      {data ? (
        <>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <Panel title={t("Vesting balance withdrawals")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "v", "Withdrawals", (d) => d.vesting), series(days, "vo", "Unique accounts", (d) => d.vestingOwners)]} />
            </Panel>
            <Panel title={t("Vested amount withdrawn")} extra={<span className="text-xs text-muted">{core}</span>}>
              <MultiSeriesChart empty="No activity in this range." series={[series(days, "vc", "Withdrawn", (d) => d.vestingCore, core, 0)]} />
            </Panel>
            <Panel title={t("Limit order updates")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "u", "Updates", (d) => d.orderUpdates)]} />
            </Panel>
            <Panel title={t("Accounts updating orders")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "uu", "Unique accounts", (d) => d.orderUpdaters)]} />
            </Panel>
            <Panel title={t("Proposal activity")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "pc", "Proposals created", (d) => d.proposalsCreated), series(days, "pu", "Proposal updates", (d) => d.proposalsUpdated)]} />
            </Panel>
            <Panel title={t("Asset burns")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "b", "Burn operations", (d) => d.burns), series(days, "bu", "Unique accounts", (d) => d.burners)]} />
            </Panel>
            <Panel title={t("Price feed publishing")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "f", "Feeds published", (d) => d.feeds)]} />
            </Panel>
            <Panel title={t("Active feed publishers")}>
              <MultiSeriesChart integer empty="No activity in this range." series={[series(days, "fp", "Active publishers", (d) => d.publishers)]} />
            </Panel>
          </div>

          <Panel
            className="mt-4"
            title={t("Feed publisher leaderboard")}
            extra={<span className="text-xs text-muted">{[data.tablesRange === "all" ? "" : t(data.tablesRange.toUpperCase()), tablesNote].filter(Boolean).join(" · ")}</span>}
          >
            {data.publishers.length ? (
              <TableScroll>
                <table className="w-full min-w-[820px] text-start text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">#</th>
                      <th className="px-4 py-2.5 font-medium">{t("Publisher")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Feeds published")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Assets fed")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Active days")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Hourly coverage (7d)")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Last feed")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.publishers.map((row, index) => (
                      <tr key={row.id} className="hover:bg-row">
                        <td className="px-4 py-3 font-mono tabular-nums text-muted">{index + 1}</td>
                        <td className="px-4 py-3"><AccountLink id={row.id} className="max-w-full" /></td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.feeds)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.assets)}</td>
                        <td className="px-4 py-3 text-end font-mono tabular-nums">
                          {formatInt(row.activeDays)}/{formatInt(row.totalDays)}
                          <span className="ms-1 text-xs text-muted">({Math.min(100, Math.round((row.activeDays / row.totalDays) * 1000) / 10)}%)</span>
                        </td>
                        <td className={`px-4 py-3 text-end font-mono tabular-nums ${row.weekHours != null && row.weekHours < 0.5 ? "text-danger" : ""}`}>
                          {row.weekHours == null ? "—" : `${Math.round(row.weekHours * 1000) / 10}%`}
                        </td>
                        <td className="px-4 py-3 text-end text-muted">{row.lastFeed ? <TimeAgo time={row.lastFeed.replace(/Z$/, "").replace(/\.\d+$/, "")} /> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No activity in this range.")}</p>}
          </Panel>
          <p className="mt-2 text-xs text-muted">
            {t("Active days counts days with at least one feed in the range. Hourly coverage is the share of hours in the last seven full UTC days with at least one feed. Publishers are ranked by feeds published.")}
          </p>

          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <CountTable title={t("Top limit order updaters")} note={tablesNote} head={t("Updates")} rows={data.topUpdaters} />
            <CountTable title={t("Top vesting withdrawers")} note={tablesNote} head={t("Withdrawals")} rows={data.topWithdrawers} amountHead={`${t("Withdrawn")} (${core})`} />
            <CountTable title={t("Top proposal creators")} note={tablesNote} head={t("Proposals")} rows={data.topProposers} />
            <Panel title={t("Most burned assets")} extra={<span className="text-xs text-muted">{tablesNote}</span>}>
              {data.burnedAssets.length ? (
                <TableScroll>
                  <table className="w-full min-w-[420px] text-start text-sm">
                    <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">{t("Asset")}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{t("Burn operations")}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{t("Unique accounts")}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{t("Amount burned")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.burnedAssets.map((row) => (
                        <tr key={row.id} className="hover:bg-row">
                          <td className="px-4 py-3"><Link to={`/asset/${row.symbol}`} className={linkClass}>{row.symbol}</Link></td>
                          <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.count)}</td>
                          <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.burners)}</td>
                          <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.amount, Math.min(row.precision, 4))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No activity in this range.")}</p>}
            </Panel>
          </div>
        </>
      ) : null}
    </div>
  )
}

function CountTable({ title, note, head, rows, amountHead }: { title: string; note: string; head: string; rows: { id: string; count: number; amount?: number }[]; amountHead?: string }) {
  const { t } = useI18n()
  return (
    <Panel title={title} extra={<span className="text-xs text-muted">{note}</span>}>
      {rows.length ? (
        <TableScroll>
          <table className="w-full min-w-[360px] text-start text-sm">
            <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">#</th>
                <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{head}</th>
                {amountHead ? <th className="px-4 py-2.5 text-end font-medium">{amountHead}</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row, index) => (
                <tr key={row.id} className="hover:bg-row">
                  <td className="px-4 py-3 font-mono tabular-nums text-muted">{index + 1}</td>
                  <td className="px-4 py-3"><AccountLink id={row.id} className="max-w-full" /></td>
                  <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.count)}</td>
                  {amountHead ? <td className="px-4 py-3 text-end font-mono tabular-nums">{formatDecimal(row.amount ?? 0, 2)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No activity in this range.")}</p>}
    </Panel>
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
