import { CopyLinkButton } from "../components/PageTools.tsx"
import { useMemo } from "react"
import { Link } from "react-router-dom"
import { MultiSeriesChart } from "../components/MultiSeriesChart.tsx"
import { AccountLink, Crumbs, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { networkNotice } from "../lib/charts.ts"
import { RANGE_IDS, type RangeId } from "../lib/esRange.ts"
import { formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { networkHasEs } from "../lib/network.ts"
import { fetchReferralsOverview, type ReferralRow } from "../lib/referrals.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"
import { useUrlNumber, useUrlState } from "../hooks/useUrlState.ts"

const TOP_OPTIONS = [25, 50, 100]
type Board = "referrers" | "registrars" | "lifetimeReferrers"
const BOARDS = ["referrers", "registrars", "lifetimeReferrers"] as const

export default function Referrals() {
  const { t } = useI18n()
  useTitle("Referral leaderboard")
  const [range, setRange] = useUrlState<RangeId>("range", "all", RANGE_IDS)
  const [topN, setTopN] = useUrlNumber("top", 50, TOP_OPTIONS)
  const [board, setBoard] = useUrlState<Board>("board", "referrers", BOARDS)
  const [search, setSearch] = useUrlState<string>("q", "")
  const query = useQuery(() => fetchReferralsOverview(topN, range), [topN, range])
  const data = query.data
  const missingIndex = !networkHasEs()
  const needle = search.trim().toLowerCase()

  const rows = useMemo(() => {
    const list = board === "registrars" ? data?.registrars : board === "lifetimeReferrers" ? data?.lifetimeReferrers : data?.referrers
    if (!list) return []
    if (!needle) return list
    return list.filter((row) => row.name.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle))
  }, [board, data, needle])

  const share = data && data.totalAccounts > 0 ? (data.lifetimeMembers / data.totalAccounts) * 100 : null
  const countLabel = board === "registrars" ? t("Registered accounts") : t("Referred accounts")

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Accounts", to: "/accounts" }, { label: "Referral leaderboard" }]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{t("Referral leaderboard")}</h1>
            <CopyLinkButton iconOnly />
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            {t("Lifetime members and the accounts that referred or registered the most accounts. Counts come from the current account index.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={String(topN)}
            aria-label={t("Top {n}", { n: topN })}
            onChange={(event) => setTopN(Number(event.target.value))}
            className="h-9 rounded-lg border border-line bg-card px-2 text-sm text-ink"
          >
            {TOP_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>{t("Top {n}", { n: value })}</option>
            ))}
          </select>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search accounts")}
            aria-label={t("Search accounts")}
            className="h-9 w-44 rounded-lg border border-line bg-card px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-link sm:w-56"
          />
        </div>
      </div>
      {missingIndex ? <div className="mt-4"><ErrorBox message={t(networkNotice)} /></div> : null}
      {query.error && networkHasEs() ? <div className="mt-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("Total accounts")} value={data ? formatInt(data.totalAccounts) : "—"} />
        <Stat label={t("Lifetime members")} value={data ? formatInt(data.lifetimeMembers) : "—"} hint={t("A lifetime member is an account whose membership expiration is in the far future (the chain's lifetime sentinel).")} />
        <Stat label={t("Share of accounts")} value={share != null ? `${share.toFixed(2)}%` : "—"} />
        <Stat label={t("Lifetime membership upgrades")} value={data ? formatInt(data.upgradeTotal) : "—"} hint={t("Unique account upgrade operations in the selected range.")} />
      </div>
      {query.loading && !data ? <div className="mt-4"><LoadingBlock lines={8} /></div> : null}
      {data ? (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            {([
              ["referrers", "Top referrers"],
              ["registrars", "Top registrars"],
              ["lifetimeReferrers", "Top lifetime referrers"],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setBoard(id)}
                className={`h-8 rounded-md border px-2.5 text-xs font-medium ${board === id ? "border-link bg-tint text-link" : "border-line text-ink"}`}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <Panel className="mt-3" title={t(board === "registrars" ? "Top registrars" : board === "lifetimeReferrers" ? "Top lifetime referrers" : "Top referrers")}>
            {rows.length ? (
              <TableScroll>
                <table className="w-full min-w-[640px] text-start text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">#</th>
                      <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{countLabel}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Lifetime referred")}</th>
                      <th className="px-4 py-2.5 text-end font-medium">{t("Share of accounts")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rows.map((row, index) => (
                      <LeaderRow key={row.id} row={row} index={index + 1} total={data.totalAccounts} />
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : <p className="px-4 py-8 text-center text-sm text-muted">{t("No matching referrers.")}</p>}
          </Panel>
          <Panel
            className="mt-4"
            title={t("Lifetime membership upgrades")}
            extra={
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
            }
          >
            <p className="border-b border-line px-4 py-3 text-sm text-muted">
              {t("New lifetime memberships from account upgrade operations. The current lifetime member count is a snapshot and can differ slightly from the cumulative upgrades.")}
              {data.bucket === "month" ? ` ${t("The All range is grouped by month.")}` : ""}
            </p>
            <MultiSeriesChart
              series={[
                { id: "upgrades", label: "Upgrades", points: data.upgrades.map((point) => ({ date: point.date, value: point.value })), digits: 0 },
                { id: "cumulative", label: "Cumulative upgrades", points: data.upgrades.map((point) => ({ date: point.date, value: point.cumulative })), digits: 0 },
              ]}
              integer
            />
          </Panel>
          <p className="mt-4 text-sm text-muted">
            <Link to="/accounts" className={linkClass}>{t("Accounts")}</Link>
            {" · "}
            {t("24h transfer, order-book, and pool activity leaders, plus current account totals and top BTS holders.")}
          </p>
        </>
      ) : null}
    </div>
  )
}

function LeaderRow({ row, index, total }: { row: ReferralRow; index: number; total: number }) {
  const share = total > 0 ? (row.accounts / total) * 100 : 0
  return (
    <tr className="hover:bg-row">
      <td className="px-4 py-3 font-mono tabular-nums text-muted">{index}</td>
      <td className="px-4 py-3"><AccountLink id={row.id} className="max-w-full" /></td>
      <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.accounts)}</td>
      <td className="px-4 py-3 text-end font-mono tabular-nums">{formatInt(row.lifetimeMembers)}</td>
      <td className="px-4 py-3 text-end font-mono tabular-nums text-muted">{share >= 10 ? share.toFixed(1) : share.toFixed(2)}%</td>
    </tr>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold text-ink">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-muted">{hint}</div> : null}
    </div>
  )
}

