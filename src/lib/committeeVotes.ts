import { fetchCommittee, type CommitteeRow } from "./chain.ts"
import { resolveAccounts } from "./directory.ts"
import { esSearch, monthIndexes, objectIndex } from "./es.ts"
import { GRAPHENE_COMMITTEE_ACCOUNT } from "./feePayer.ts"
import { networkHasEs } from "./network.ts"

const YEAR_MS = 365 * 86400000
const COMMITTEE = GRAPHENE_COMMITTEE_ACCOUNT

export type MemberRole = "serving" | "not-serving" | "non-member"

export type VoteEvent = {
  type: 22 | 23
  time: string
  payer: string
  proposal: string
  trxId?: string
  activeAdd: string[]
  activeRemove: string[]
  ownerAdd: string[]
  ownerRemove: string[]
  keyAdd: string[]
  keyRemove: string[]
}

export type AccountVoteRow = {
  account: string
  role: MemberRole
  committeeId?: string
  /** Account approvals added (active or owner) in proposal_update ops. */
  approvals: number
  removals: number
  approvedProposals: string[]
  removedProposals: string[]
  /** Approvals on proposals that required committee-account. */
  committeeApprovals: number
  updatesPushed: number
  creates: number
  keyApprovals: number
}

export type CommitteeProposalRow = {
  id: string
  proposer: string
  time: string
  expiration?: string
  opTypes: number[]
  required: string[]
  available: string[]
  events: VoteEvent[]
}

export type CommitteeVotes = {
  since: string
  members: AccountVoteRow[]
  others: AccountVoteRow[]
  committeeProposals: CommitteeProposalRow[]
  updates: number
  creates: number
  keyOnlyUpdates: number
  truncated: boolean
}

type EsOp = {
  operation_type?: number
  operation_id_num?: number
  block_data?: { block_time?: string; trx_id?: string }
  operation_history?: {
    fee_payer?: string
    op_object?: {
      fee_paying_account?: string
      proposal?: string
      active_approvals_to_add?: string[]
      active_approvals_to_remove?: string[]
      owner_approvals_to_add?: string[]
      owner_approvals_to_remove?: string[]
      key_approvals_to_add?: string[]
      key_approvals_to_remove?: string[]
    }
    operation_result_object?: { data_string?: string }
  }
}

type IndexedProposal = {
  id?: string
  proposer?: string
  block_time?: string
  expiration_time?: string
  required_active_approvals?: string[]
  available_active_approvals?: string[]
  proposed_transaction?: { operations_object?: { which?: number }[] }
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item) : []
}

function emptyRow(account: string, role: MemberRole, committeeId?: string): AccountVoteRow {
  return {
    account,
    role,
    committeeId,
    approvals: 0,
    removals: 0,
    approvedProposals: [],
    removedProposals: [],
    committeeApprovals: 0,
    updatesPushed: 0,
    creates: 0,
    keyApprovals: 0,
  }
}

function asEvent(src: EsOp): VoteEvent | null {
  const type = src.operation_type
  if (type !== 22 && type !== 23) return null
  const op = src.operation_history?.op_object ?? {}
  const proposal = type === 23
    ? (op.proposal || src.operation_history?.operation_result_object?.data_string || "")
    : (src.operation_history?.operation_result_object?.data_string || op.proposal || "")
  return {
    type,
    time: src.block_data?.block_time ?? "",
    payer: src.operation_history?.fee_payer || op.fee_paying_account || "",
    proposal,
    trxId: src.block_data?.trx_id,
    activeAdd: asList(op.active_approvals_to_add),
    activeRemove: asList(op.active_approvals_to_remove),
    ownerAdd: asList(op.owner_approvals_to_add),
    ownerRemove: asList(op.owner_approvals_to_remove),
    keyAdd: asList(op.key_approvals_to_add),
    keyRemove: asList(op.key_approvals_to_remove),
  }
}

/**
 * Committee voting record for the past year: account approvals and removals from
 * proposal_update, creates from proposal_create, crossed with the live committee list
 * and with proposals that require committee-account.
 */
export async function fetchCommitteeVotes(): Promise<CommitteeVotes> {
  const end = new Date()
  const start = new Date(end.getTime() - YEAR_MS)
  const since = start.toISOString().slice(0, 19)
  const committee = await fetchCommittee()
  if (!networkHasEs()) {
    return {
      since,
      members: committee.rows.map((row) => rowFromMember(row)),
      others: [],
      committeeProposals: [],
      updates: 0,
      creates: 0,
      keyOnlyUpdates: 0,
      truncated: false,
    }
  }

  const index = monthIndexes(start, end)
  const [opsData, proposalData] = await Promise.all([
    esSearch<EsOp>(index, {
      size: 2000,
      track_total_hits: true,
      collapse: { field: "operation_id_num" },
      sort: [{ "block_data.block_time": "asc" }, { operation_id_num: "asc" }],
      query: {
        bool: {
          filter: [
            { terms: { operation_type: [22, 23] } },
            { range: { "block_data.block_time": { gte: since } } },
          ],
        },
      },
      _source: [
        "operation_type",
        "operation_id_num",
        "block_data",
        "operation_history.fee_payer",
        "operation_history.op_object",
        "operation_history.operation_result_object",
      ],
    }),
    esSearch<IndexedProposal>(objectIndex("proposal"), {
      size: 100,
      track_total_hits: true,
      sort: [{ block_time: "desc" }],
      query: {
        bool: {
          filter: [
            { term: { "required_active_approvals.keyword": COMMITTEE } },
            { range: { block_time: { gte: since } } },
          ],
        },
      },
      _source: [
        "id",
        "proposer",
        "block_time",
        "expiration_time",
        "required_active_approvals",
        "available_active_approvals",
        "proposed_transaction.operations_object.which",
      ],
    }).catch(() => null),
  ])

  const seen = new Set<string>()
  const events: VoteEvent[] = []
  for (const hit of opsData.hits?.hits ?? []) {
    const event = asEvent(hit._source ?? {})
    if (!event) continue
    const key = `${event.type}:${event.proposal}:${event.time}:${event.payer}:${event.activeAdd.join()}:${event.keyAdd.join()}`
    if (seen.has(key)) continue
    seen.add(key)
    events.push(event)
  }

  const committeeIds = new Set((proposalData?.hits?.hits ?? []).map((hit) => hit._source?.id).filter((id): id is string => !!id))
  const serving = new Map<string, CommitteeRow>()
  const registered = new Map<string, CommitteeRow>()
  for (const row of committee.rows) {
    registered.set(row.account, row)
    if (row.active) serving.set(row.account, row)
  }

  const byAccount = new Map<string, AccountVoteRow>()
  function rowOf(account: string): AccountVoteRow {
    let row = byAccount.get(account)
    if (!row) {
      const member = registered.get(account)
      const role: MemberRole = member ? (member.active ? "serving" : "not-serving") : "non-member"
      row = emptyRow(account, role, member?.id)
      byAccount.set(account, row)
    }
    return row
  }

  for (const row of committee.rows) rowOf(row.account)

  let updates = 0
  let creates = 0
  let keyOnlyUpdates = 0
  const eventsByProposal = new Map<string, VoteEvent[]>()

  for (const event of events) {
    if (event.proposal) {
      const list = eventsByProposal.get(event.proposal) ?? []
      list.push(event)
      eventsByProposal.set(event.proposal, list)
    }
    if (event.payer) {
      const payer = rowOf(event.payer)
      if (event.type === 22) {
        creates += 1
        payer.creates += 1
      } else {
        updates += 1
        payer.updatesPushed += 1
        if (event.keyAdd.length) payer.keyApprovals += event.keyAdd.length
        const accountAdds = event.activeAdd.length + event.ownerAdd.length
        const accountRemoves = event.activeRemove.length + event.ownerRemove.length
        if (!accountAdds && !accountRemoves && event.keyAdd.length) keyOnlyUpdates += 1
      }
    }
    if (event.type !== 23) continue
    const committeeProposal = event.proposal ? committeeIds.has(event.proposal) : false
    for (const account of [...event.activeAdd, ...event.ownerAdd]) {
      const row = rowOf(account)
      row.approvals += 1
      if (event.proposal && !row.approvedProposals.includes(event.proposal)) row.approvedProposals.push(event.proposal)
      if (committeeProposal) row.committeeApprovals += 1
    }
    for (const account of [...event.activeRemove, ...event.ownerRemove]) {
      const row = rowOf(account)
      row.removals += 1
      if (event.proposal && !row.removedProposals.includes(event.proposal)) row.removedProposals.push(event.proposal)
    }
  }

  const committeeProposals: CommitteeProposalRow[] = (proposalData?.hits?.hits ?? []).flatMap((hit) => {
    const src = hit._source ?? {}
    if (!src.id) return []
    return [{
      id: src.id,
      proposer: src.proposer ?? "",
      time: src.block_time ?? "",
      expiration: src.expiration_time,
      opTypes: (src.proposed_transaction?.operations_object ?? []).map((op) => Number(op.which ?? -1)).filter((type) => type >= 0),
      required: asList(src.required_active_approvals),
      available: asList(src.available_active_approvals),
      events: eventsByProposal.get(src.id) ?? [],
    }]
  })

  const ids = [
    ...byAccount.keys(),
    ...committeeProposals.flatMap((row) => [row.proposer, ...row.required, ...row.available, ...row.events.map((event) => event.payer)]),
  ]
  await resolveAccounts(ids).catch(() => undefined)

  const all = [...byAccount.values()]
  const members = all
    .filter((row) => row.role !== "non-member")
    .sort((a, b) => {
      if (a.role === "serving" && b.role !== "serving") return -1
      if (a.role !== "serving" && b.role === "serving") return 1
      return b.committeeApprovals - a.committeeApprovals || b.approvals - a.approvals || a.account.localeCompare(b.account)
    })
  const others = all
    .filter((row) => row.role === "non-member" && (row.approvals || row.removals || row.updatesPushed || row.creates || row.keyApprovals))
    .sort((a, b) => b.updatesPushed - a.updatesPushed || b.creates - a.creates || b.approvals - a.approvals)

  return {
    since,
    members,
    others,
    committeeProposals,
    updates,
    creates,
    keyOnlyUpdates,
    // collapse still reports the raw document total; we only miss rows if we hit the request size.
    truncated: (opsData.hits?.hits?.length ?? 0) >= 2000,
  }
}

function rowFromMember(row: CommitteeRow): AccountVoteRow {
  return emptyRow(row.account, row.active ? "serving" : "not-serving", row.id)
}
