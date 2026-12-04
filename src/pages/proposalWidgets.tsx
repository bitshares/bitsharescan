import { Link } from "react-router-dom"
import { AccountLink, TypeBadge } from "../components/widgets.tsx"
import { FormatTime } from "../components/Now.tsx"
import { useI18n } from "../lib/i18n.tsx"
import { formatInt } from "../lib/format.ts"
import { listedApprovers, shortKey, type ApprovalEvent, type ApprovalSummary, type AuthMember, type AuthTree } from "../lib/approvals.ts"
import { proposalOpen, type ProposalRow } from "../lib/proposals.ts"
import { accountLabel } from "../lib/directory.ts"
import { linkClass } from "../lib/utils.ts"
import type { ProposalOutcome } from "../lib/proposalOutcome.ts"

export function ProposalStatus({ row, live, outcome }: { row: ProposalRow; live?: boolean; outcome?: ProposalOutcome | null }) {
  const { t } = useI18n()
  const result = outcome ?? row.outcome
  if (result) return <OutcomeBadge outcome={result} reason={row.fail_reason} />
  const open = proposalOpen(row)
  const onChain = live ?? row.live
  if (row.fail_reason) {
    return (
      <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs text-red-800" title={row.fail_reason}>
        {t("Failed: {reason}", { reason: String(row.fail_reason).slice(0, 60) })}
      </span>
    )
  }
  if (open && onChain !== false) {
    return <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">{t("Pending approval")}</span>
  }
  if (open) return <span className="text-xs text-muted">{t("Executed or removed")}</span>
  return <span className="text-xs text-muted">{t(onChain === false ? "Closed (executed or expired)" : "Closed")}</span>
}

const OUTCOME_LABEL: Record<ProposalOutcome["kind"], string> = {
  pending: "Pending approval",
  "failed-pending": "Execution failed · waiting for expiration",
  failed: "Execution failed",
  deleted: "Deleted",
  "executed-early": "Executed on approval",
  "executed-expiry": "Executed at expiration",
  expired: "Expired without executing",
  removed: "Removed from the chain",
}

const OUTCOME_TONE: Record<ProposalOutcome["kind"], string> = {
  pending: "bg-amber-50 text-amber-800",
  "failed-pending": "bg-red-50 text-red-800",
  failed: "bg-red-50 text-red-800",
  deleted: "bg-slate-100 text-slate-700",
  "executed-early": "bg-emerald-50 text-emerald-800",
  "executed-expiry": "bg-emerald-50 text-emerald-800",
  expired: "bg-slate-100 text-slate-600",
  removed: "bg-slate-100 text-slate-600",
}

export function OutcomeBadge({ outcome, reason }: { outcome: ProposalOutcome; reason?: string }) {
  const { t } = useI18n()
  const failed = outcome.kind === "failed" || outcome.kind === "failed-pending"
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${OUTCOME_TONE[outcome.kind]}`} title={failed && reason ? reason : undefined} data-proposal-outcome={outcome.kind}>
      {t(OUTCOME_LABEL[outcome.kind])}
    </span>
  )
}

/** Detail rows for the outcome: when, where, by whom, and the operations it produced. */
export function OutcomeDetail({ outcome, reason }: { outcome: ProposalOutcome; reason?: string }) {
  const { t } = useI18n()
  const note: Record<ProposalOutcome["kind"], string> = {
    pending: "Still on chain and waiting for approvals.",
    "failed-pending": "The chain tried to execute it and failed. It stays on chain until it expires and is tried again then.",
    failed: "The chain tried to execute it and failed; it left the chain without executing.",
    deleted: "Deleted with proposal_delete (operation 24) before it executed.",
    "executed-early": "The last approval (proposal_update, operation 23) completed the required authority, so the operations ran in that same transaction, before the expiration time.",
    "executed-expiry": "Approved before the review period ended; the operations ran as virtual operations in the first block at the expiration time.",
    expired: "Not enough approvals by the expiration time, and no execution or deletion is in the operation index.",
    removed: "No longer on chain before its expiration time, and the operation index has no execution or deletion for it.",
  }
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <OutcomeBadge outcome={outcome} reason={reason} />
        {outcome.time ? <FormatTime time={outcome.time} /> : null}
        {outcome.blockNum ? <Link to={`/block/${outcome.blockNum}`} className={linkClass}>#{formatInt(outcome.blockNum)}</Link> : null}
        {outcome.trxId ? <Link to={`/tx/${outcome.trxId}`} className={`${linkClass} font-mono text-xs`}>{outcome.trxId.slice(0, 16)}…</Link> : null}
        {outcome.by && (outcome.kind === "deleted" || outcome.kind === "executed-early") ? <span className="inline-flex items-center gap-1 text-xs text-muted">{t("by")} <AccountLink id={outcome.by} /></span> : null}
      </div>
      <p className="text-xs text-muted">{t(note[outcome.kind])}</p>
      {(outcome.kind === "failed" || outcome.kind === "failed-pending") && reason ? <p className="break-words text-xs text-danger">{reason}</p> : null}
      {outcome.ops.length ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-muted">{t("Executed operations ({n})", { n: outcome.ops.length })}</span>
          {outcome.ops.slice(0, 8).map((op) => (
            <span key={op.opId} className="inline-flex items-center gap-1">
              <TypeBadge type={op.type} virtual />
              <Link to={`/op/${op.opId}`} className={`${linkClass} font-mono`}>{op.opId}</Link>
            </span>
          ))}
          {outcome.ops.length > 8 ? <span className="text-muted">+{outcome.ops.length - 8}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

export function ProposalTypes({ types }: { types: number[] }) {
  const unique = [...new Set(types)]
  const shown = unique.slice(0, 3)
  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((type) => (
        <TypeBadge key={type} type={type} />
      ))}
      {unique.length > shown.length ? <span className="text-xs text-muted">+{unique.length - shown.length}</span> : null}
      {types.length > 1 ? <span className="text-xs text-muted">×{types.length}</span> : null}
    </div>
  )
}

export function AccountList({ ids }: { ids?: string[] }) {
  if (!ids?.length) return <span className="text-muted">—</span>
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {ids.map((id) => (
        <AccountLink key={id} id={id} />
      ))}
    </div>
  )
}

export function MiniIdenticon({ name, size = 16 }: { name: string; size?: number }) {
  let hash = 0
  for (const char of name) hash = (hash * 33 + char.charCodeAt(0)) >>> 0
  const color = `hsl(${hash % 360} 58% 42%)`
  const cells = Array.from({ length: 25 }, (_, index) => ((hash >> (index % 24)) ^ index) % 3 !== 0)
  return (
    <span
      className="inline-grid shrink-0 grid-cols-5 gap-px rounded-sm p-px"
      style={{ background: color, width: size, height: size }}
      aria-hidden
    >
      {cells.map((on, index) => (
        <span key={index} className={on ? "rounded-[1px] bg-white/90" : "rounded-[1px] bg-black/10"} />
      ))}
    </span>
  )
}

function weightLabel(approved: number, needed: number) {
  return `${formatInt(approved)} / ${formatInt(needed)}`
}

export function ApprovalProgress({ summary, compact = false }: { summary?: ApprovalSummary; compact?: boolean }) {
  const { t } = useI18n()
  if (!summary?.roots.length) return <span className="text-muted">—</span>
  const approvers = listedApprovers(summary)
  return (
    <div className="flex min-w-[9rem] flex-col gap-1">
      {summary.roots.map((root) => {
        const ratio = root.threshold > 0 ? Math.min(100, (root.approvedWeight / root.threshold) * 100) : 0
        return (
          <div key={`${root.role}:${root.id}`}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-mono tabular-nums">{weightLabel(root.approvedWeight, root.threshold)}</span>
              <span className={root.authorized ? "text-emerald-700" : "text-amber-800"}>
                {t(root.authorized ? "Authorized" : "Not yet authorized")}
              </span>
            </div>
            <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-line">
              <div
                className={`h-full rounded-full ${root.authorized ? "bg-emerald-600" : "bg-amber-500"}`}
                style={{ width: `${ratio}%` }}
              />
            </div>
          </div>
        )
      })}
      {approvers.length ? (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {approvers.slice(0, compact ? 6 : 12).map((item) =>
            item.kind === "account" ? (
              <span key={item.id} className="inline-flex items-center gap-1" title={accountLabel(item.id)}>
                <MiniIdenticon name={accountLabel(item.id)} />
                {compact ? null : <AccountLink id={item.id} />}
              </span>
            ) : (
              <span key={item.id} className="font-mono text-[11px] text-muted" title={item.id}>
                {t("Key")} {shortKey(item.id, 4)}
              </span>
            ),
          )}
          {approvers.length > (compact ? 6 : 12) ? (
            <span className="text-[11px] text-muted">+{approvers.length - (compact ? 6 : 12)}</span>
          ) : null}
        </div>
      ) : (
        <span className="text-[11px] text-muted">{t("No approvals yet")}</span>
      )}
    </div>
  )
}

function MemberRow({ member, depth }: { member: AuthMember; depth: number }) {
  const { t } = useI18n()
  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5" style={{ paddingInlineStart: depth * 16 }}>
        {member.kind === "account" ? (
          <span className="inline-flex items-center gap-1.5">
            <MiniIdenticon name={accountLabel(member.id)} size={14} />
            <AccountLink id={member.id} />
          </span>
        ) : (
          <span className="font-mono text-xs" title={member.id}>
            {t("Key")} {shortKey(member.id)}
          </span>
        )}
        <span className="text-[11px] text-muted">{t("Weight {weight}", { weight: formatInt(member.weight) })}</span>
        <span className={`text-[11px] ${member.approved ? "text-emerald-700" : "text-muted"}`}>
          {t(member.approved ? "Approved" : "Pending approval")}
        </span>
      </div>
      {member.child && member.child.members.length ? (
        <MemberList tree={member.child} depth={depth + 1} />
      ) : null}
    </li>
  )
}

function MemberList({ tree, depth }: { tree: AuthTree; depth: number }) {
  return (
    <ul className="text-sm">
      {tree.members.map((member) => (
        <MemberRow key={`${member.kind}:${member.id}`} member={member} depth={depth} />
      ))}
    </ul>
  )
}

export function AuthorityTrees({ summary }: { summary?: ApprovalSummary }) {
  const { t } = useI18n()
  if (!summary?.roots.length) return <span className="text-muted">—</span>
  return (
    <div className="space-y-4">
      {summary.reconstructed ? (
        <p className="text-xs text-amber-800">{t("Approvals reconstructed from operation history.")}</p>
      ) : null}
      {summary.roots.map((root) => (
        <div key={`${root.role}:${root.id}`} className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <MiniIdenticon name={accountLabel(root.id)} />
            <AccountLink id={root.id} />
            <span className="text-xs text-muted">{t(root.role === "owner" ? "Owner authority" : "Active authority")}</span>
            <span className="font-mono text-xs tabular-nums">{weightLabel(root.approvedWeight, root.threshold)}</span>
            <span className={`text-xs ${root.authorized ? "text-emerald-700" : "text-amber-800"}`}>
              {t(root.authorized ? "Authorized" : "Not yet authorized")}
            </span>
            {root.voteWeighted ? (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                {t("Vote-weighted")}
              </span>
            ) : null}
          </div>
          {root.voteWeighted ? (
            <p className="text-[11px] text-muted">
              {t("Committee and witness approvals use vote weights, not one vote per member.")}
            </p>
          ) : null}
          <MemberList tree={root} depth={0} />
        </div>
      ))}
    </div>
  )
}

function eventText(event: ApprovalEvent, t: (text: string, vars?: Record<string, string | number>) => string): string {
  if (event.type === 22) return t("Created this proposal")
  if (event.type === 24) return t("Deleted this proposal")
  const parts: string[] = []
  const names = (ids: string[]) => ids.map((id) => accountLabel(id)).join(", ")
  if (event.activeAdd.length) parts.push(t("added an active approval for {name}", { name: names(event.activeAdd) }))
  if (event.activeRemove.length) parts.push(t("removed the active approval of {name}", { name: names(event.activeRemove) }))
  if (event.ownerAdd.length) parts.push(t("added an owner approval for {name}", { name: names(event.ownerAdd) }))
  if (event.ownerRemove.length) parts.push(t("removed the owner approval of {name}", { name: names(event.ownerRemove) }))
  if (event.keyAdd.length) parts.push(t("added a key approval {key}", { key: event.keyAdd.map((key) => shortKey(key)).join(", ") }))
  if (event.keyRemove.length) parts.push(t("removed the key approval {key}", { key: event.keyRemove.map((key) => shortKey(key)).join(", ") }))
  return parts.join("; ") || t("Updated this proposal")
}

export function ApprovalTimeline({ events, proposer }: { events?: ApprovalEvent[]; proposer?: string }) {
  const { t } = useI18n()
  const rows = events ?? []
  if (!rows.length && !proposer) return <span className="text-muted">—</span>
  const shown = rows.length
    ? rows
    : [{ type: 22 as const, payer: proposer, time: undefined, block: undefined, trxId: undefined, activeAdd: [], activeRemove: [], ownerAdd: [], ownerRemove: [], keyAdd: [], keyRemove: [] }]
  return (
    <ol className="space-y-3">
      {shown.map((event, index) => (
        <li key={`${event.trxId ?? "x"}-${event.type}-${index}`} className="text-sm">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {event.payer ? <AccountLink id={event.payer} /> : <span className="text-muted">—</span>}
            <span>{eventText(event, t)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
            {event.time ? <FormatTime time={event.time} /> : null}
            {event.block ? (
              <Link to={`/block/${event.block}`} className={linkClass}>
                #{formatInt(event.block)}
              </Link>
            ) : null}
            {event.trxId ? (
              <Link to={`/tx/${event.trxId}`} className={`${linkClass} font-mono`}>
                {event.trxId}
              </Link>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )
}
