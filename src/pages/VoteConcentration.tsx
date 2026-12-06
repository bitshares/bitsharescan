import { Link } from "react-router-dom"
import { AccountLink, Crumbs, Empty, ErrorBox, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { compactNumber, formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { coreSymbol } from "../lib/network.ts"
import { fetchVoteConcentration } from "../lib/voteConcentration.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

export default function VoteConcentration() {
  const { t } = useI18n()
  useTitle("Vote concentration")
  const query = useQuery(() => fetchVoteConcentration(), [])
  const core = coreSymbol()
  const targets = query.data?.targets ?? []
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Governance" }, { label: "Vote concentration" }]} />
      <h1 className="text-2xl font-semibold">{t("Vote concentration")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Top voters and proxies for active witnesses and committee members. Voting power uses vp_active when available. A full recursive proxy tree is not expanded.")}
      </p>
      {query.data?.note ? <p className="mb-3 text-xs text-muted">{t(query.data.note)}</p> : null}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Mini label={t("Active targets")} value={query.data ? formatInt(targets.length) : "—"} />
        <Mini label={t("Proxy hubs")} value={query.data ? formatInt(query.data.proxies.length) : "—"} />
        <Mini label={t("Core asset")} value={core} />
      </div>
      {query.loading ? <LoadingBlock lines={6} /> : null}
      {query.error ? <ErrorBox message={query.error} onRetry={query.reload} /> : null}
      {query.data && !targets.length ? <Empty title={t("No voter data.")} body={query.data.note ?? undefined} /> : null}

      {query.data?.proxies.length ? (
        <Panel title={t("Largest proxies")} className="mb-4">
          <TableScroll>
            <table className="w-full min-w-[640px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Proxy")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Voting power")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Targets")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {query.data.proxies.map((row) => (
                  <tr key={row.id} className="hover:bg-row">
                    <td className="px-4 py-2.5"><AccountLink id={row.id} /></td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{compactNumber(row.power)} {core}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.targets)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Panel>
      ) : null}

      {targets.map((target) => (
        <Panel
          key={target.id}
          className="mb-4"
          title={`${target.kind === "Witness" ? t("Witness") : t("Committee")} · ${target.name}`}
          extra={<Link className={`${linkClass} text-xs`} to={`/object/${target.id}`}>{target.id}</Link>}
        >
          <div className="grid gap-2 border-b border-line px-4 py-3 text-xs text-muted sm:grid-cols-4">
            <div>{t("Votes")}: <span className="font-mono text-ink">{compactNumber(target.totalVotes)} {core}</span></div>
            <div>{t("Indexed voters")}: <span className="font-mono text-ink">{formatInt(target.voterCount)}</span></div>
            <div>{t("Top voter share")}: <span className="font-mono text-ink">{(target.topShare * 100).toFixed(1)}%</span></div>
            <div>{t("Proxied share")}: <span className="font-mono text-ink">{(target.proxiedShare * 100).toFixed(1)}%</span></div>
          </div>
          <TableScroll>
            <table className="w-full min-w-[720px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Voter")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Voting power")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Votes via proxy")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {target.voters.map((voter) => (
                  <tr key={voter.id} className="hover:bg-row">
                    <td className="px-4 py-2.5"><AccountLink id={voter.id} /></td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{compactNumber(voter.power)} {core}</td>
                    <td className="px-4 py-2.5">{voter.proxy ? <AccountLink id={voter.proxy} /> : <span className="text-muted">{t("Self")}</span>}</td>
                  </tr>
                ))}
                {!target.voters.length ? (
                  <tr><td colSpan={3} className="px-4 py-6 text-center text-sm text-muted">{t("No voters in the account index.")}</td></tr>
                ) : null}
              </tbody>
            </table>
          </TableScroll>
        </Panel>
      ))}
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
