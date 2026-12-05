import { fetchCommittee, fetchWitnesses, type CommitteeRow, type WitnessRow } from "./chain.ts"
import { accountLabel, resolveAccounts } from "./directory.ts"
import { objectIndex, esSearch } from "./es.ts"
import { toFloat } from "./format.ts"
import { networkHasEs } from "./network.ts"
import { db } from "./node.ts"

const PROXY_TO_SELF = "1.2.5"
const TOP_VOTERS = 25

export type VoterStake = {
  id: string
  name: string
  /** Voting power attributed to this account (vp_active when available). */
  power: number
  proxy: string | null
  proxyName: string | null
}

export type TargetConcentration = {
  kind: "Witness" | "Committee"
  id: string
  account: string
  name: string
  voteId: string
  totalVotes: number
  active: boolean
  voters: VoterStake[]
  voterCount: number
  /** Share of listed top-voter power held by the largest voter (0–1). */
  topShare: number
  /** Share held through a voting proxy (not self). */
  proxiedShare: number
}

export type VoteConcentration = {
  targets: TargetConcentration[]
  proxies: Array<{ id: string; name: string; power: number; targets: number }>
  note: string | null
}

export async function fetchVoteConcentration(): Promise<VoteConcentration> {
  const [witnesses, committee] = await Promise.all([fetchWitnesses(), fetchCommittee()])
  const activeWitnesses = witnesses.rows.filter((row) => row.active)
  const activeCommittee = committee.rows.filter((row) => row.active)
  const targets = [...activeWitnesses.map((row) => ({ kind: "Witness" as const, row })), ...activeCommittee.map((row) => ({ kind: "Committee" as const, row }))]

  if (!networkHasEs()) {
    return {
      targets: [],
      proxies: [],
      note: "Vote concentration needs the public account index (Elasticsearch).",
    }
  }

  const built: TargetConcentration[] = []
  for (const target of targets) {
    const voteId = target.row.voteId
    if (!voteId) continue
    const page = await votersFor(voteId)
    const accounts = page.rows.map((row) => row.id)
    await resolveAccounts(accounts)
    const stats = await loadVotingStats(accounts)
    const voters: VoterStake[] = []
    for (const row of page.rows) {
      const st = stats.get(row.id)
      const power = st?.power ?? 0
      const proxy = st?.proxy && st.proxy !== PROXY_TO_SELF ? st.proxy : null
      voters.push({
        id: row.id,
        name: accountLabel(row.id) || row.name,
        power,
        proxy,
        proxyName: proxy ? accountLabel(proxy) : null,
      })
    }
    voters.sort((a, b) => b.power - a.power)
    const powerSum = voters.reduce((sum, row) => sum + row.power, 0) || 1
    const topShare = (voters[0]?.power ?? 0) / powerSum
    const proxiedShare = voters.filter((row) => row.proxy).reduce((sum, row) => sum + row.power, 0) / powerSum
    built.push({
      kind: target.kind,
      id: target.row.id,
      account: target.row.account,
      name: target.row.name,
      voteId,
      totalVotes: toFloat(target.row.votes, 5),
      active: true,
      voters,
      voterCount: page.total,
      topShare,
      proxiedShare,
    })
  }

  const proxyMap = new Map<string, { id: string; name: string; power: number; targets: Set<string> }>()
  for (const target of built) {
    for (const voter of target.voters) {
      if (!voter.proxy) continue
      const row = proxyMap.get(voter.proxy) ?? { id: voter.proxy, name: voter.proxyName || accountLabel(voter.proxy), power: 0, targets: new Set<string>() }
      row.power += voter.power
      row.targets.add(target.id)
      proxyMap.set(voter.proxy, row)
    }
  }
  await resolveAccounts([...proxyMap.keys()])
  const proxies = [...proxyMap.values()]
    .map((row) => ({ id: row.id, name: accountLabel(row.id) || row.name, power: row.power, targets: row.targets.size }))
    .sort((a, b) => b.power - a.power)
    .slice(0, 30)

  built.sort((a, b) => b.totalVotes - a.totalVotes)
  return {
    targets: built,
    proxies,
    note: "Top voters are from the account index; voting power uses each account's vp_active when present. Full recursive proxy trees are not expanded.",
  }
}

async function votersFor(voteId: string): Promise<{ rows: Array<{ id: string; name: string }>; total: number }> {
  const data = await esSearch<{ id?: string; name?: string }>(objectIndex("account"), {
    size: TOP_VOTERS,
    track_total_hits: true,
    query: { term: { "options.votes.keyword": voteId } },
    _source: ["id", "name"],
  })
  const rows = (data.hits?.hits ?? []).map((hit) => ({
    id: hit._source?.id ?? hit._id ?? "",
    name: hit._source?.name ?? "",
  })).filter((row) => row.id)
  const total = typeof data.hits?.total === "number" ? data.hits.total : data.hits?.total?.value ?? rows.length
  return { rows, total }
}

async function loadVotingStats(accountIds: string[]): Promise<Map<string, { power: number; proxy: string | null }>> {
  const out = new Map<string, { power: number; proxy: string | null }>()
  if (!accountIds.length) return out
  for (let i = 0; i < accountIds.length; i += 50) {
    const chunk = accountIds.slice(i, i + 50)
    const rows = await db<Array<[string, {
      account?: { id?: string; options?: { voting_account?: string } }
      statistics?: { vp_active?: string | number }
    } | null]>>("get_full_accounts", [chunk, false]).catch(() => null)
    if (rows) {
      for (const pair of rows) {
        const full = pair?.[1]
        const id = full?.account?.id
        if (!id) continue
        out.set(id, {
          power: toFloat(full.statistics?.vp_active ?? 0, 5),
          proxy: full.account?.options?.voting_account ?? null,
        })
      }
      continue
    }
    const objects = (await db<Array<{ id?: string; options?: { voting_account?: string } } | null>>("get_objects", [chunk])) ?? []
    for (const row of objects) {
      if (!row?.id) continue
      out.set(row.id, { power: 0, proxy: row.options?.voting_account ?? null })
    }
  }
  return out
}

export type { WitnessRow, CommitteeRow }
