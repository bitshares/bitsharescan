import { Link } from "react-router-dom"
import { FormatTime } from "./Now.tsx"
import { AccountLink, ErrorBox, LoadingBlock } from "./widgets.tsx"
import { useQuery } from "../hooks/useQuery.ts"
import { fetchCommitteeVotes, type AccountVoteRow, type MemberRole } from "../lib/committeeVotes.ts"
import { formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { opLabel } from "../lib/ops.ts"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "./ui/table-scroll.tsx"

function RoleBadge({ role }: { role: MemberRole }) {
  const { t } = useI18n()
  if (role === "serving") {
    return <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-success">{t("Serving")}</span>
  }
  if (role === "not-serving") {
    return <span className="rounded-full bg-chip px-1.5 py-0.5 text-[10px] font-medium text-muted">{t("Not serving")}</span>
  }
  return <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">{t("Non-member")}</span>
}

function AccountTable({ rows, showCreates = true }: { rows: AccountVoteRow[]; showCreates?: boolean }) {
  const { t } = useI18n()
  if (!rows.length) return <p className="px-4 py-6 text-sm text-muted">{t("No proposal activity in this window.")}</p>
  return (
    <TableScroll>
      <table className="w-full min-w-[960px] text-start text-sm">
        <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
          <tr>
            <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
            <th className="px-4 py-2.5 font-medium">{t("Role")}</th>
            <th className="px-4 py-2.5 text-end font-medium">{t("Approvals added")}</th>
            <th className="px-4 py-2.5 text-end font-medium">{t("Approvals removed")}</th>
            <th className="px-4 py-2.5 text-end font-medium">{t("Committee proposals approved")}</th>
            <th className="px-4 py-2.5 text-end font-medium">{t("Updates pushed")}</th>
            {showCreates ? <th className="px-4 py-2.5 text-end font-medium">{t("Proposals created")}</th> : null}
            <th className="px-4 py-2.5 text-end font-medium">{t("Key approvals")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.account} className="hover:bg-row">
              <td className="px-4 py-2.5">
                <AccountLink id={row.account} />
                {row.committeeId ? <div className="text-[11px] text-muted"><Link className={linkClass} to={`/object/${row.committeeId}`}>{row.committeeId}</Link></div> : null}
              </td>
              <td className="px-4 py-2.5"><RoleBadge role={row.role} /></td>
              <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.approvals)}</td>
              <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.removals)}</td>
              <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.committeeApprovals)}</td>
              <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.updatesPushed)}</td>
              {showCreates ? <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.creates)}</td> : null}
              <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.keyApprovals)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  )
}

export function CommitteeVotes() {
  const { t } = useI18n()
  const query = useQuery(() => fetchCommitteeVotes(), [])
  const data = query.data
  const servingIdle = (data?.members ?? []).filter((row) => row.role === "serving" && !row.approvals && !row.committeeApprovals)
  return (
    <div data-committee-votes="">
      {query.loading && !data ? <LoadingBlock lines={8} /> : null}
      {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {data ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 px-4 pt-4 sm:grid-cols-4">
            <Mini label={t("Proposal updates")} value={formatInt(data.updates)} />
            <Mini label={t("Proposals created")} value={formatInt(data.creates)} />
            <Mini label={t("Committee proposals")} value={formatInt(data.committeeProposals.length)} />
            <Mini label={t("Key-only updates")} value={formatInt(data.keyOnlyUpdates)} />
          </div>
          <p className="px-4 text-sm text-muted">
            {t("{n} proposal updates · {c} proposals created in the past year.", { n: formatInt(data.updates), c: formatInt(data.creates) })}
            {data.keyOnlyUpdates ? ` ${t("{n} of those updates only added a key approval, not an account approval.", { n: formatInt(data.keyOnlyUpdates) })}` : ""}
            {data.truncated ? ` ${t("The operation index returned more rows than this page loaded; counts may be incomplete.")}` : ""}
          </p>
          <p className="px-4 text-xs text-muted">
            {t("Approvals and removals from proposal_update (operation 23) and proposal_create (operation 22) over the past year, cross-checked with the active committee list. Fee payers are not assumed to be members.")}
            {" "}
            {t("Most proposal updates in this window are ordinary user or DAO proposals, not committee business. Non-members are flagged.")}
            {" "}
            {t("committee-account uses vote-weighted authorities. A member with enough weight can satisfy the threshold alone, so other members may not need to sign.")}
            {" "}
            {t("A missing approval is not a formal abstain. Some proposals have a very short review period after the threshold is met.")}
          </p>

          <section>
            <h3 className="px-4 text-sm font-semibold">{t("Committee proposals")}</h3>
            <p className="px-4 pb-3 text-xs text-muted">{t("Proposals that list committee-account (1.2.0) as a required active approval.")}</p>
            {data.committeeProposals.length ? (
              <TableScroll>
                <table className="w-full min-w-[920px] text-start text-sm">
                  <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">{t("Proposal")}</th>
                      <th className="px-4 py-2.5 font-medium">{t("Time")}</th>
                      <th className="px-4 py-2.5 font-medium">{t("Proposer")}</th>
                      <th className="px-4 py-2.5 font-medium">{t("Operations")}</th>
                      <th className="px-4 py-2.5 font-medium">{t("Approvals added")}</th>
                      <th className="px-4 py-2.5 font-medium">{t("Pushed by")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line align-top">
                    {data.committeeProposals.map((row) => {
                      const approvers = [...new Set(row.events.flatMap((event) => [...event.activeAdd, ...event.ownerAdd]))]
                      const payers = [...new Set(row.events.map((event) => event.payer).filter(Boolean))]
                      return (
                        <tr key={row.id} className="hover:bg-row">
                          <td className="px-4 py-2.5"><Link className={`${linkClass} font-mono`} to={`/proposal/${row.id}`}>{row.id}</Link></td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted"><FormatTime time={row.time} /></td>
                          <td className="px-4 py-2.5"><AccountLink id={row.proposer} /></td>
                          <td className="px-4 py-2.5 text-xs">{row.opTypes.map((type) => opLabel(type)).join(", ") || "—"}</td>
                          <td className="px-4 py-2.5">
                            {approvers.length ? approvers.map((id) => <div key={id}><AccountLink id={id} /></div>) : <span className="text-muted">—</span>}
                          </td>
                          <td className="px-4 py-2.5">
                            {payers.length ? payers.map((id) => <div key={id}><AccountLink id={id} /></div>) : <span className="text-muted">—</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
            ) : <p className="px-4 pb-4 text-sm text-muted">{t("No committee proposals in this window.")}</p>}
          </section>

          <section>
            <h3 className="px-4 text-sm font-semibold">{t("Member activity")}</h3>
            <p className="px-4 pb-3 text-xs text-muted">
              {t("Every registered committee member, including those with no recorded approval in this window.")}
              {servingIdle.length ? ` ${t("{n} serving members have no recorded account approval on these proposals.", { n: formatInt(servingIdle.length) })}` : ""}
            </p>
            <AccountTable rows={data.members} showCreates={false} />
          </section>

          <section>
            <h3 className="px-4 pb-3 text-sm font-semibold">{t("Who pushed updates")}</h3>
            <p className="px-4 pb-3 text-xs text-muted">{t("Fee payers of proposal_create and proposal_update. Top payers are often helper or DAO accounts, not committee members.")}</p>
            <AccountTable rows={data.others} />
          </section>
        </div>
      ) : null}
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
