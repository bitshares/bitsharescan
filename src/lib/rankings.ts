import { resolveAccounts } from "./directory.ts"
import { esSearch, monthIndexes } from "./es.ts"

/**
 * Account rankings from the operation indexes, over a rolling window ending now.
 *
 * Every operation is indexed once per account it involves, so a plain terms aggregation double counts
 * (a transfer is indexed for both sender and receiver). The PAYER filter keeps only the copy whose indexed
 * account is the fee payer, which is the sender of a transfer, and gives exactly one document per operation.
 * Fills are virtual and only involve the order owner, so each fill is already a single document.
 */

export const RANKING_WINDOWS = ["7d", "30d", "1y"] as const
export type RankingWindow = (typeof RANKING_WINDOWS)[number]

const WINDOW_DAYS: Record<RankingWindow, number> = { "7d": 7, "30d": 30, "1y": 365 }

export type RankingKind = "fees" | "traders" | "transfers"
export type RankingSort = "count" | "value"

const CORE = "1.3.0"
const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}
const REAL = { term: { "operation_history.is_virtual": false } }

export type RankingRow = {
  id: string
  /** Operations (fees, transfers) or fills (traders). */
  count: number
  /** BTS fees paid, BTS transferred, or BTS traded (the BTS leg of fills), whole BTS. */
  value: number
  /** Traders only: share of fills where the account was the maker, 0..1. */
  makerShare?: number
}

export type RankingResult = {
  kind: RankingKind
  sort: RankingSort
  window: RankingWindow
  start: string
  end: string
  rows: RankingRow[]
}

type Bucket = {
  key?: string
  doc_count?: number
  fee?: { value?: number }
  vol?: { value?: number }
  amt?: { amt?: { value?: number } }
  bts?: { doc_count?: number; vol?: { value?: number } }
  maker?: { doc_count?: number }
}

const FILL_VOLUME =
  "doc['operation_history.op_object.pays.asset_id.keyword'].size()!=0 && doc['operation_history.op_object.pays.asset_id.keyword'].value=='1.3.0' ? doc['operation_history.op_object.pays.amount'].value : (doc['operation_history.op_object.receives.asset_id.keyword'].size()!=0 && doc['operation_history.op_object.receives.asset_id.keyword'].value=='1.3.0' ? doc['operation_history.op_object.receives.amount'].value : 0)"

const FILL_BTS_LEG = {
  bool: {
    should: [
      { term: { "operation_history.op_object.pays.asset_id": CORE } },
      { term: { "operation_history.op_object.receives.asset_id": CORE } },
    ],
    minimum_should_match: 1,
  },
}

function windowOf(window: RankingWindow) {
  const end = new Date()
  const start = new Date(end.getTime() - WINDOW_DAYS[window] * 86_400_000)
  return { start, end, index: monthIndexes(start, end) }
}

function range(start: Date, end: Date) {
  return { range: { "block_data.block_time": { gte: start.toISOString().slice(0, 19), lte: end.toISOString().slice(0, 19) } } }
}

const SIZE = 25

type Spec = {
  filters: unknown[]
  field: string
  /** Sub-aggregations that give `value`. */
  valueAggs: Record<string, unknown>
  /** Path used to order buckets by value. */
  valueOrder: string
  read: (bucket: Bucket) => number
  extra?: Record<string, unknown>
}

function spec(kind: RankingKind): Spec {
  if (kind === "fees") {
    return {
      filters: [REAL, PAYER, { term: { "operation_history.op_object.fee.asset_id": CORE } }],
      field: "operation_history.fee_payer.keyword",
      valueAggs: { fee: { sum: { field: "operation_history.op_object.fee.amount" } } },
      valueOrder: "fee",
      read: (bucket) => (bucket.fee?.value ?? 0) / 1e5,
    }
  }
  if (kind === "transfers") {
    return {
      filters: [{ term: { operation_type: 0 } }, PAYER],
      field: "operation_history.fee_payer.keyword",
      valueAggs: {
        bts: {
          filter: { term: { "operation_history.op_object.amount_.asset_id": CORE } },
          aggs: { vol: { sum: { field: "operation_history.op_object.amount_.amount" } } },
        },
      },
      valueOrder: "bts>vol",
      read: (bucket) => (bucket.bts?.vol?.value ?? 0) / 1e5,
    }
  }
  return {
    filters: [{ term: { operation_type: 4 } }],
    field: "operation_history.op_object.account_id.keyword",
    valueAggs: { vol: { sum: { script: { source: FILL_VOLUME } } } },
    valueOrder: "vol",
    read: (bucket) => (bucket.vol?.value ?? 0) / 1e5,
    extra: { maker: { filter: { term: { "operation_history.op_object.is_maker": true } } } },
  }
}

function buckets(data: { aggregations?: unknown }): Bucket[] {
  const rows = (data.aggregations as { rows?: { buckets?: Bucket[] } } | undefined)?.rows?.buckets
  return rows ?? []
}

export async function fetchRanking(kind: RankingKind, window: RankingWindow, sort: RankingSort): Promise<RankingResult> {
  const { start, end, index } = windowOf(window)
  const s = spec(kind)
  // Fee payers are always ranked by fees paid. Traders and senders can be ranked by count or by BTS volume.
  const byValue = kind === "fees" || sort === "value"
  const order = byValue ? { [s.valueOrder]: "desc" } : { _count: "desc" }
  const effectiveSort: RankingSort = kind === "fees" ? "value" : sort
  const filters = [range(start, end), ...s.filters]
  // Volume order for traders only makes sense among fills that touch BTS, so the terms sit under that filter.
  const volumeScope = kind === "traders" && byValue
  const inner = { terms: { field: s.field, size: SIZE, order }, aggs: { ...s.valueAggs, ...(s.extra ?? {}) } }
  const first = await esSearch<unknown>(index, {
    size: 0,
    track_total_hits: false,
    query: { bool: { filter: volumeScope ? [...filters, FILL_BTS_LEG] : filters } },
    aggs: { rows: inner },
  })
  let found = buckets(first)
  if (volumeScope && found.length) {
    // The first query only counted BTS-leg fills; fetch each account's total fill count and maker share.
    const second = await esSearch<unknown>(index, {
      size: 0,
      track_total_hits: false,
      query: { bool: { filter: filters } },
      aggs: {
        rows: {
          terms: { field: s.field, size: SIZE, include: found.map((row) => String(row.key)) },
          aggs: { maker: { filter: { term: { "operation_history.op_object.is_maker": true } } } },
        },
      },
    })
    const totals = new Map(buckets(second).map((row) => [String(row.key), row]))
    found = found.map((row) => ({ ...row, doc_count: totals.get(String(row.key))?.doc_count ?? row.doc_count, maker: totals.get(String(row.key))?.maker }))
  }
  const rows: RankingRow[] = found.map((bucket) => ({
    id: String(bucket.key),
    count: bucket.doc_count ?? 0,
    value: s.read(bucket),
    makerShare: kind === "traders" && bucket.doc_count ? (bucket.maker?.doc_count ?? 0) / bucket.doc_count : undefined,
  }))
  await resolveAccounts(rows.map((row) => row.id))
  return { kind, sort: effectiveSort, window, start: start.toISOString(), end: end.toISOString(), rows }
}
