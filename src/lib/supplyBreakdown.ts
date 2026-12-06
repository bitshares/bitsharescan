import { fetchAllDeals, fetchAllOffers, fetchAllPools, fetchAllFunds, fetchAllTickets } from "./defi.ts"
import { resolveAssets, peekAsset } from "./directory.ts"
import { allOpIndexes, esSearch, objectIndex } from "./es.ts"
import { currentNetwork } from "./network.ts"
import { db } from "./node.ts"

/**
 * Where is BTS? The current supply of the core asset, split into the places it can sit. Every part is read from its own
 * source and the rest is shown as unclassified, so nothing here is forced to add up:
 *
 *  - indexed liquid balances: ES `objects-balance` (account balances, owner `owner_`)
 *  - open sell orders: ES `objects-limitorder`; orders owned by null-account (1.2.3) mirror individual settlement funds
 *    (the engine keeps `for_sale == individual_settlement_fund`), so they are counted once, as collateral
 *  - tickets: node `list_tickets`
 *  - smartcoin collateral: node `get_call_orders` per BTS-backed smartcoin, plus the settlement funds, individual settlement
 *    funds and accumulated collateral fees held in each asset's data
 *  - liquidity pools, credit offers, credit deal collateral, SameT funds: node lists
 *  - unclaimed genesis balances (1.15.x): a static snapshot, not live
 *  - asset fee pools: `fee_pool` of every asset's dynamic data
 *  - confidential: `confidential_supply`
 */

const CORE = "1.3.0"
const NULL_ACCOUNT = "1.2.3"
const CALL_LIMIT = 300
const CONCURRENCY = 32
const TTL_MS = 5 * 60_000

export type SupplyKey =
  | "liquid"
  | "orders"
  | "tickets"
  | "calls"
  | "globalFunds"
  | "individualFunds"
  | "collateralFees"
  | "pools"
  | "offers"
  | "deals"
  | "samet"
  | "unclaimed"
  | "feePools"
  | "confidential"
  | "unclassified"

export type SupplyPart = {
  key: SupplyKey
  /** Whole BTS. */
  amount: number
  /** Sources that are not live (static snapshot) or only a lower bound. */
  note?: "snapshot" | "lowerBound" | "residual"
}

export type CollateralRow = {
  assetId: string
  symbol: string
  predictionMarket: boolean
  positions: number
  /** Whole BTS locked in open call orders. */
  calls: number
  globalFund: number
  individualFund: number
  collateralFees: number
  total: number
  /** The call-order page was full, so `calls` may be short. */
  truncated: boolean
}

export type TicketYear = { year: string; created: number; amount: number }
export type TicketType = { type: string; count: number; amount: number }

export type SupplyBreakdown = {
  /** Whole BTS. */
  supply: number
  maxSupply: number
  reserve: number
  parts: SupplyPart[]
  accounted: number
  unclassified: number
  holders: number
  orders: { count: number; total: number; settlementOrders: number; regular: number }
  tickets: { count: number; byType: TicketType[]; years: TicketYear[] }
  collateral: CollateralRow[]
  failedCollateral: number
  unclaimedAt: string | null
  /** When the live parts were read (ms). */
  at: number
}

function whole(raw: string | number | bigint | null | undefined, precision = 5): number {
  const n = Number(raw ?? 0)
  return Number.isFinite(n) ? n / 10 ** precision : 0
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 0)) }, () => worker()))
  return out
}

type Dyn = { id?: string; current_supply?: string | number; confidential_supply?: string | number; fee_pool?: string | number; accumulated_collateral_fees?: string | number }

/**
 * Every dynamic asset data object (2.3.N, one per asset, ids are contiguous), read as waves of parallel 100-id batches
 * until a batch comes back empty. This replaced an Elasticsearch listing that took four sequential pages and about
 * 5 s before anything else could start.
 */
async function allDynamicRows(): Promise<Dyn[]> {
  const rows: Dyn[] = []
  const WAVE = 40
  for (let wave = 0; wave < 10; wave += 1) {
    const results = await Promise.all(
      Array.from({ length: WAVE }, (_, index) => {
        const from = (wave * WAVE + index) * 100
        return db<Array<Dyn | null>>("get_objects", [Array.from({ length: 100 }, (_, j) => `2.3.${from + j}`)]).catch(() => [] as Array<Dyn | null>)
      }),
    )
    let ended = false
    for (const chunk of results) {
      const present = (chunk ?? []).filter((row): row is Dyn => !!row && typeof row === "object")
      if (!present.length) ended = true
      rows.push(...present)
    }
    if (ended) break
  }
  return rows
}

type BitRow = {
  id?: string
  asset_id?: string
  settlement_fund?: string | number
  individual_settlement_fund?: string | number
  is_prediction_market?: boolean
  options?: { short_backing_asset?: string }
}

async function ticketTrend(): Promise<TicketYear[]> {
  const payer =
    "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value"
  const data = await esSearch<unknown>(allOpIndexes(), {
    size: 0,
    track_total_hits: false,
    query: { bool: { filter: [{ term: { operation_type: 57 } }, { script: { script: { source: payer } } }] } },
    aggs: {
      years: {
        date_histogram: { field: "block_data.block_time", calendar_interval: "year", format: "yyyy" },
        aggs: { amount: { sum: { field: "operation_history.op_object.amount_.amount" } } },
      },
    },
  })
  const buckets = (data.aggregations?.years as unknown as { buckets?: Array<{ key_as_string?: string; doc_count?: number; amount?: { value?: number } }> } | undefined)?.buckets ?? []
  return buckets.map((bucket) => ({ year: bucket.key_as_string ?? "", created: bucket.doc_count ?? 0, amount: whole(bucket.amount?.value ?? 0) }))
}

export type SupplyHead = { supply: number; maxSupply: number; reserve: number }

/** Current and maximum supply: one node call, so the top cards fill in at once while the breakdown is still loading. */
export async function fetchSupplyHead(): Promise<SupplyHead> {
  const rows = await db<Array<Record<string, unknown> | null>>("get_objects", [["2.3.0", CORE]])
  const supply = whole((rows[0] as Dyn | null)?.current_supply)
  const maxSupply = whole(((rows[1] ?? {}) as { options?: { max_supply?: string | number } }).options?.max_supply)
  return { supply, maxSupply, reserve: maxSupply > 0 ? maxSupply - supply : 0 }
}

/** Indexed liquid BTS balances: one Elasticsearch aggregation. */
export async function fetchSupplyLiquid(): Promise<{ liquid: number; holders: number }> {
  const balances = await esSearch<unknown>(objectIndex("balance"), {
    size: 0,
    track_total_hits: true,
    query: { bool: { filter: [{ term: { asset_type: CORE } }, { range: { balance: { gt: 0 } } }] } },
    aggs: { total: { sum: { field: "balance" } } },
  })
  const holders = (typeof balances.hits?.total === "object" ? balances.hits.total.value : Number(balances.hits?.total ?? 0)) || 0
  return { liquid: whole(balances.aggregations?.total?.value), holders }
}

let cache: { at: number; value: Promise<SupplyBreakdown> } | null = null

export function fetchSupplyBreakdown(): Promise<SupplyBreakdown> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  const value = load().catch((error: unknown) => {
    if (cache?.value === value) cache = null
    throw error
  })
  cache = { at: Date.now(), value }
  return value
}

async function load(): Promise<SupplyBreakdown> {
  const at = Date.now()
  const [coreRows, dynRows] = await Promise.all([db<Array<Record<string, unknown> | null>>("get_objects", [["2.3.0", CORE]]), allDynamicRows()])
  const dyn0 = (coreRows[0] ?? {}) as Dyn
  const asset0 = (coreRows[1] ?? {}) as { options?: { max_supply?: string | number } }
  const supply = whole(dyn0.current_supply)
  const maxSupply = whole(asset0.options?.max_supply)
  const confidential = whole(dyn0.confidential_supply)

  const [balances, liveOrders, nullOrders, bitData, tickets, pools, offers, deals, funds, unclaimed, years] = await Promise.all([
    esSearch<unknown>(objectIndex("balance"), {
      size: 0,
      track_total_hits: true,
      query: { bool: { filter: [{ term: { asset_type: CORE } }, { range: { balance: { gt: 0 } } }] } },
      aggs: { total: { sum: { field: "balance" } } },
    }),
    esSearch<unknown>(objectIndex("limitorder"), {
      size: 0,
      track_total_hits: true,
      query: { bool: { filter: [{ term: { "sell_price.base.asset_id.keyword": CORE } }, { range: { expiration: { gte: "now" } } }] } },
      aggs: { total: { sum: { field: "for_sale" } } },
    }),
    esSearch<{ for_sale?: string | number; sell_price?: { quote?: { asset_id?: string } } }>(objectIndex("limitorder"), {
      size: 200,
      track_total_hits: false,
      query: {
        bool: {
          filter: [
            { term: { "sell_price.base.asset_id.keyword": CORE } },
            { term: { "seller.keyword": NULL_ACCOUNT } },
            { range: { expiration: { gte: "now" } } },
          ],
        },
      },
      _source: ["for_sale", "sell_price.quote.asset_id"],
    }),
    esSearch<BitRow>(objectIndex("bitasset"), {
      size: 1000,
      track_total_hits: false,
      query: { term: { "options.short_backing_asset": CORE } },
      _source: ["id", "asset_id", "settlement_fund", "individual_settlement_fund", "is_prediction_market", "options.short_backing_asset"],
    }),
    fetchAllTickets(),
    fetchAllPools(),
    fetchAllOffers(),
    fetchAllDeals(),
    fetchAllFunds(),
    loadUnclaimed(),
    ticketTrend().catch(() => [] as TicketYear[]),
  ])

  const liquid = whole(balances.aggregations?.total?.value)
  const holders = (typeof balances.hits?.total === "object" ? balances.hits.total.value : Number(balances.hits?.total ?? 0)) || 0
  const ordersTotal = whole(liveOrders.aggregations?.total?.value)
  const ordersCount = typeof liveOrders.hits?.total === "object" ? liveOrders.hits.total.value : Number(liveOrders.hits?.total ?? 0)

  // Dynamic data by asset instance (2.3.N belongs to 1.3.N).
  const dynByAsset = new Map<string, Dyn>()
  let feePools = 0
  for (const row of dynRows) {
    feePools += whole(row.fee_pool)
    const instance = row.id?.split(".")[2]
    if (instance) dynByAsset.set(`1.3.${instance}`, row)
  }

  const bits = (bitData.hits?.hits ?? []).map((hit) => hit._source).filter((row): row is BitRow => !!row?.asset_id)
  const candidates = bits.filter((row) => {
    const d = dynByAsset.get(row.asset_id!)
    return Number(d?.current_supply ?? 0) > 0 || Number(row.settlement_fund ?? 0) > 0 || Number(row.individual_settlement_fund ?? 0) > 0
  })
  let failedCollateral = 0
  const callRows = await mapPool(candidates, CONCURRENCY, async (row) => {
    try {
      const calls = (await db<Array<Record<string, unknown>>>("get_call_orders", [row.asset_id, CALL_LIMIT])) ?? []
      return { row, calls }
    } catch {
      failedCollateral += 1
      return { row, calls: [] as Array<Record<string, unknown>> }
    }
  })
  await resolveAssets(candidates.map((row) => row.asset_id)).catch(() => undefined)
  const collateral: CollateralRow[] = []
  const fundByAsset = new Map<string, number>()
  for (const { row, calls } of callRows) {
    const callAmount = calls.reduce((sum, call) => sum + whole(call.collateral as string | number), 0)
    const globalFund = whole(row.settlement_fund)
    const individualFund = whole(row.individual_settlement_fund)
    const collateralFees = whole(dynByAsset.get(row.asset_id!)?.accumulated_collateral_fees)
    fundByAsset.set(row.asset_id!, individualFund)
    const total = callAmount + globalFund + individualFund + collateralFees
    if (!(total > 0)) continue
    collateral.push({
      assetId: row.asset_id!,
      symbol: peekAsset(row.asset_id)?.symbol ?? row.asset_id!,
      predictionMarket: Boolean(row.is_prediction_market),
      positions: calls.length,
      calls: callAmount,
      globalFund,
      individualFund,
      collateralFees,
      total,
      truncated: calls.length >= CALL_LIMIT,
    })
  }
  collateral.sort((a, b) => b.total - a.total)

  // null-account orders that sell BTS mirror individual settlement funds; count them once, under the fund.
  let settlementOrders = 0
  for (const hit of nullOrders.hits?.hits ?? []) {
    const quote = hit._source?.sell_price?.quote?.asset_id ?? ""
    const sale = whole(hit._source?.for_sale)
    settlementOrders += Math.min(sale, fundByAsset.get(quote) ?? 0)
  }
  const regularOrders = Math.max(0, ordersTotal - settlementOrders)

  const ticketRows = tickets.filter((row) => row.amount?.asset_id === CORE)
  const ticketTypes = new Map<string, TicketType>()
  let ticketAmount = 0
  for (const row of ticketRows) {
    const amount = whole(row.amount.amount)
    ticketAmount += amount
    const entry = ticketTypes.get(row.current_type) ?? { type: row.current_type, count: 0, amount: 0 }
    entry.count += 1
    entry.amount += amount
    ticketTypes.set(row.current_type, entry)
  }

  const sum = (pick: (row: CollateralRow) => number) => collateral.reduce((total, row) => total + pick(row), 0)
  const poolBts = pools.reduce((total, pool) => total + (pool.asset_a === CORE ? whole(pool.balance_a) : 0) + (pool.asset_b === CORE ? whole(pool.balance_b) : 0), 0)
  const offerBts = offers.reduce((total, offer) => total + (offer.asset_type === CORE ? whole(offer.current_balance) : 0), 0)
  const dealBts = deals.reduce((total, deal) => total + (deal.collateral_asset === CORE ? whole(deal.collateral_amount) : 0), 0)
  const sametBts = funds.reduce((total, fund) => total + (fund.asset_type === CORE ? whole(fund.balance) : 0), 0)

  const parts: SupplyPart[] = [
    { key: "liquid", amount: liquid },
    { key: "orders", amount: regularOrders },
    { key: "tickets", amount: ticketAmount },
    { key: "calls", amount: sum((row) => row.calls), note: collateral.some((row) => row.truncated) ? "lowerBound" : undefined },
    { key: "globalFunds", amount: sum((row) => row.globalFund) },
    { key: "individualFunds", amount: sum((row) => row.individualFund) },
    { key: "collateralFees", amount: sum((row) => row.collateralFees) },
    { key: "pools", amount: poolBts },
    { key: "offers", amount: offerBts },
    { key: "deals", amount: dealBts },
    { key: "samet", amount: sametBts },
    { key: "unclaimed", amount: unclaimed.amount, note: unclaimed.at ? "snapshot" : undefined },
    { key: "feePools", amount: feePools },
    { key: "confidential", amount: confidential },
  ]
  const accounted = parts.reduce((total, part) => total + part.amount, 0)
  const unclassified = supply - accounted
  parts.push({ key: "unclassified", amount: unclassified, note: "residual" })

  return {
    supply,
    maxSupply,
    reserve: maxSupply > 0 ? maxSupply - supply : 0,
    parts,
    accounted,
    unclassified,
    holders,
    orders: { count: ordersCount, total: ordersTotal, settlementOrders, regular: regularOrders },
    tickets: { count: ticketRows.length, byType: [...ticketTypes.values()].sort((a, b) => b.amount - a.amount), years },
    collateral,
    failedCollateral,
    unclaimedAt: unclaimed.at,
    at,
  }
}

async function loadUnclaimed(): Promise<{ amount: number; at: string | null }> {
  if (currentNetwork() !== "mainnet") return { amount: 0, at: null }
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}data/unclaimed-balances.json`)
    if (!response.ok) return { amount: 0, at: null }
    const data = (await response.json()) as { generatedAt?: string; core?: { amount?: string } }
    return { amount: whole(data.core?.amount), at: data.generatedAt ?? null }
  } catch {
    return { amount: 0, at: null }
  }
}
