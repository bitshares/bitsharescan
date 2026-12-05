import { esSearch, objectIndex } from "./es.ts"
import { tagsForAccount } from "./labels.ts"

/**
 * Holder concentration of one asset from the Elasticsearch balance index (`objects-balance`, holder `owner_`).
 *
 * The denominator is the sum of the indexed non-zero account balances, not the current supply: BTS in open orders,
 * tickets, collateral, pools and unclaimed genesis balances is not an account balance and is not in the index.
 * HHI is the sum of squared shares (0..10,000) over the same indexed balances.
 */

export const TOP_STEPS = [1, 10, 50, 100] as const

export type ConcentrationRow = { owner: string; balance: number; exchange: string | null }

export type Concentration = {
  assetId: string
  holders: number
  /** Sum of indexed balances, raw units. */
  indexed: number
  /** Share of the indexed balances held by the top N holders, 0..1 (keys are 1, 10, 50, 100). */
  top: Record<number, number>
  /** Share of the top N that sits in labelled exchange wallets, 0..1 of the indexed total. */
  topExchange: Record<number, number>
  hhi: number
  /** 10,000 / HHI: how many equal holders would give the same concentration. */
  effectiveHolders: number
  rows: ConcentrationRow[]
}

export async function fetchConcentration(assetId: string): Promise<Concentration> {
  const data = await esSearch<{ owner_?: string; balance?: string | number }>(objectIndex("balance"), {
    size: 100,
    track_total_hits: true,
    query: { bool: { filter: [{ term: { asset_type: assetId } }, { range: { balance: { gt: 0 } } }] } },
    sort: [{ balance: "desc" }],
    _source: ["owner_", "balance"],
    aggs: {
      total: { sum: { field: "balance" } },
      squares: { sum: { script: { source: "double b = doc['balance'].value; return b * b;" } } },
    },
  })
  const total = typeof data.hits?.total === "object" ? data.hits.total.value : Number(data.hits?.total ?? 0)
  const indexed = Number(data.aggregations?.total?.value ?? 0)
  const squares = Number(data.aggregations?.squares?.value ?? 0)
  const rows: ConcentrationRow[] = (data.hits?.hits ?? []).map((hit) => {
    const owner = hit._source?.owner_ ?? ""
    const tag = tagsForAccount(owner).find((item) => item.kind === "exchange")
    return { owner, balance: Number(hit._source?.balance ?? 0), exchange: tag ? (tag.detail ?? tag.label) : null }
  })
  const top: Record<number, number> = {}
  const topExchange: Record<number, number> = {}
  for (const step of TOP_STEPS) {
    const slice = rows.slice(0, step)
    top[step] = indexed > 0 ? slice.reduce((sum, row) => sum + row.balance, 0) / indexed : 0
    topExchange[step] = indexed > 0 ? slice.filter((row) => row.exchange).reduce((sum, row) => sum + row.balance, 0) / indexed : 0
  }
  const hhi = indexed > 0 ? (squares / (indexed * indexed)) * 10_000 : 0
  return { assetId, holders: total, indexed, top, topExchange, hhi, effectiveHolders: hhi > 0 ? 10_000 / hhi : 0, rows }
}
