import { peekAsset, resolveAssets } from "./directory.ts"
import { currentNetwork, networkHasEs } from "./network.ts"
import type { Amount } from "./directory.ts"
import { allOpIndexes, esSearch, esSearchDeep, esTotal, isIndexUnavailable, MAX_RESULT_WINDOW, monthIndex, monthIndexes, objectIndex } from "./es.ts"
import type { EsResponse } from "./es.ts"
import { parseChainTime, toFloat } from "./format.ts"
import { dedupeOps, hydrateOps, toOpView } from "./ops.ts"
import type { OpView } from "./ops.ts"
import { fetchAccountOpsFromNode } from "./accountHistoryNode.ts"

const SOURCE = ["block_data", "operation_type", "operation_id_num", "operation_history", "account_history"]

export type OpPage = {
  rows: OpView[]
  total: number
  relation: "eq" | "gte"
  /** The total comes from an approximate distinct count. */
  approx?: boolean
  /** Set when the rows came from the node's history API because the operation index was unavailable. */
  source?: "node"
  node?: { total: number; retained: number; scanned: number; partial: boolean }
  /** Why the fallback was used. */
  fallback?: "no-index" | "error" | "forced"
}

const PAYER_ONCE = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}

type TrxBucket = { key: string; doc_count: number; fees?: { buckets?: Array<{ key: string; s?: { value?: number } }> } }

/** Operation count and summed fee per transaction. The index holds one document per account, so only the fee payer's copy counts. */
async function annotateTransactions(rows: OpView[], index: string): Promise<void> {
  const ids = [...new Set(rows.map((row) => row.trxId).filter(Boolean))]
  if (!ids.length) return
  const data = await esSearch<never>(index, {
    size: 0,
    track_total_hits: false,
    query: {
      bool: {
        filter: [
          { terms: { "block_data.trx_id.keyword": ids } },
          { term: { "operation_history.is_virtual": false } },
          PAYER_ONCE,
        ],
      },
    },
    aggs: {
      trx: {
        terms: { field: "block_data.trx_id.keyword", size: ids.length },
        aggs: {
          fees: {
            terms: { field: "operation_history.op_object.fee.asset_id.keyword", size: 5 },
            aggs: { s: { sum: { field: "operation_history.op_object.fee.amount" } } },
          },
        },
      },
    },
  })
  const buckets = ((data.aggregations as unknown as { trx?: { buckets?: TrxBucket[] } } | undefined)?.trx?.buckets) ?? []
  const byId = new Map(buckets.map((bucket) => [bucket.key, bucket]))
  for (const row of rows) {
    const bucket = byId.get(row.trxId)
    if (!bucket || bucket.doc_count < 2) continue
    row.trxOpCount = bucket.doc_count
    const fees = bucket.fees?.buckets ?? []
    // Only a single fee asset can be summed honestly.
    if (fees.length === 1 && fees[0]?.s?.value != null) row.trxFee = { amount: String(Math.round(fees[0].s.value)), asset_id: fees[0].key }
  }
}

type EsOp = Parameters<typeof toOpView>[0]

function rowsFrom(data: EsResponse<EsOp>): OpView[] {
  return (data.hits?.hits ?? []).map((hit, index) => toOpView(hit._source ?? {}, index))
}

export async function fetchDailyOps(days = 14): Promise<{ date: string; ops: number }[]> {
  // Whole UTC days: today's partial count would always look like a sudden drop.
  const now = new Date()
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const start = new Date(today - days * 86400000)
  const end = new Date(today - 1000)
  const data = await esSearch<EsOp>(monthIndexes(start, end), {
    size: 0,
    query: {
      range: {
        "block_data.block_time": {
          gte: start.toISOString(),
          lte: end.toISOString(),
        },
      },
    },
    aggs: {
      per_day: {
        date_histogram: {
          field: "block_data.block_time",
          calendar_interval: "day",
          min_doc_count: 0,
          extended_bounds: { min: start.toISOString(), max: end.toISOString() },
        },
        aggs: { ops: { cardinality: { field: "operation_id_num" } } },
      },
    },
  })
  const buckets = data.aggregations?.per_day?.buckets ?? []
  return buckets.map((bucket) => ({
    date: (bucket.key_as_string ?? "").slice(0, 10),
    ops: bucket.ops?.value ?? 0,
  }))
}

const TOTAL_KEY = "bitscan.op-total.v2"

/** Cache key per network, so testnet never shows the mainnet total (or the reverse). */
function totalKey() {
  return `${TOTAL_KEY}.${currentNetwork()}`
}

export async function fetchOperationTotal(): Promise<number | null> {
  if (!networkHasEs()) return null
  const network = currentNetwork()
  try {
    // Drop the old key that was shared by both networks.
    sessionStorage.removeItem(TOTAL_KEY)
    const raw = sessionStorage.getItem(totalKey())
    if (raw) {
      const saved = JSON.parse(raw) as { at?: number; value?: number; network?: string }
      if (saved.at && saved.network === network && typeof saved.value === "number" && Date.now() - saved.at < 5 * 60_000) return saved.value
    }
  } catch {
    /* ignore a full or private session store */
  }
  // Operation ids (1.11.x) are issued one per operation, real or virtual, starting at 0, so the newest id plus one
  // is the exact all-time count. A distinct count over the whole index took ~45 s and was approximate.
  const data = await esSearch<EsOp>(allOpIndexes(), {
    size: 0,
    track_total_hits: false,
    aggs: { newest: { max: { field: "operation_id_num" } } },
  })
  const newest = (data.aggregations as { newest?: { value?: number } } | undefined)?.newest?.value
  if (typeof newest !== "number") return null
  const value = newest + 1
  try {
    sessionStorage.setItem(totalKey(), JSON.stringify({ at: Date.now(), value, network }))
  } catch {
    /* ignore */
  }
  return value
}

function operationTypeFilter(types: number[]): Record<string, unknown> | null {
  const unique = [...new Set(types.filter((type) => Number.isInteger(type) && type >= 0))]
  if (!unique.length) return null
  if (unique.length === 1) return { term: { operation_type: unique[0] } }
  return { terms: { operation_type: unique } }
}

export async function fetchLatestTransactions(limit: number, page = 1, types: number[] = [], withTotal = true): Promise<OpPage> {
  const end = new Date()
  const start = new Date(end.getTime() - 3 * 86400000)
  const typeFilter = operationTypeFilter(types)
  const index = monthIndexes(start, end)
  const data = await esSearch<EsOp>(index, {
    from: (page - 1) * limit,
    size: limit,
    track_total_hits: false,
    sort: [{ "block_data.block_time": "desc" }, { operation_id_num: "desc" }],
    query: {
      bool: {
        filter: [
          { term: { "operation_history.is_virtual": false } },
          { range: { "block_data.block_time": { gte: start.toISOString().slice(0, 19) } } },
          ...(typeFilter ? [typeFilter] : []),
        ],
        must_not: [{ term: { "block_data.trx_id.keyword": "" } }],
      },
    },
    collapse: { field: "block_data.trx_id.keyword" },
    ...(withTotal ? { aggs: { trx_count: { cardinality: { field: "block_data.trx_id.keyword", precision_threshold: 40000 } } } } : {}),
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await Promise.all([hydrateOps(rows), annotateTransactions(rows, index).catch(() => undefined)])
  const count = Number((data.aggregations as { trx_count?: { value?: number } } | undefined)?.trx_count?.value ?? 0)
  return { rows, total: count, relation: "eq", approx: count > 40000 }
}

export async function fetchLatestOperations(limit: number, page = 1, types: number[] = []): Promise<OpPage> {
  const end = new Date()
  const start = new Date(end.getTime() - 3 * 86400000)
  const typeFilter = operationTypeFilter(types)
  const data = await esSearch<EsOp>(monthIndexes(start, end), {
    from: (page - 1) * limit,
    size: limit,
    track_total_hits: false,
    sort: [{ "block_data.block_time": "desc" }, { operation_id_num: "desc" }],
    query: {
      bool: {
        filter: [
          { range: { "block_data.block_time": { gte: start.toISOString().slice(0, 19) } } },
          ...(typeFilter ? [typeFilter] : []),
        ],
      },
    },
    collapse: { field: "operation_id_num" },
    aggs: { op_count: { cardinality: { field: "operation_id_num", precision_threshold: 40000 } } },
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await hydrateOps(rows)
  const count = Number((data.aggregations as { op_count?: { value?: number } } | undefined)?.op_count?.value ?? 0)
  return { rows, total: count, relation: "eq", approx: count > 40000 }
}

/** After an index failure, go straight to the node for a minute instead of waiting on a dead index again. */
let indexDownUntil = 0
const INDEX_TIMEOUT_MS = 15000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The operation index timed out")), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * One account's operations, newest first. Reads the operation index; when there is none for this network
 * or it fails, falls back to the node's history API (see accountHistoryNode.ts). `source: "node"` forces that.
 */
export async function fetchAccountOps(
  accountId: string,
  page: number,
  pageSize: number,
  type: number | null,
  source: "auto" | "node" = "auto",
): Promise<OpPage> {
  const fallback = async (reason: NonNullable<OpPage["fallback"]>) => ({ ...(await fetchAccountOpsFromNode(accountId, page, pageSize, type)), fallback: reason })
  if (source === "node") return fallback("forced")
  if (!networkHasEs()) return fallback("no-index")
  if (Date.now() < indexDownUntil) return fallback("error")
  try {
    return await withTimeout(fetchAccountOpsFromIndex(accountId, page, pageSize, type), INDEX_TIMEOUT_MS)
  } catch (error) {
    indexDownUntil = Date.now() + 60000
    try {
      return await fallback("error")
    } catch {
      throw error
    }
  }
}

async function fetchAccountOpsFromIndex(
  accountId: string,
  page: number,
  pageSize: number,
  type: number | null,
): Promise<OpPage> {
  const filter: Record<string, unknown>[] = [{ term: { "account_history.account": accountId } }]
  if (type != null) filter.push({ term: { operation_type: type } })
  const offset = (page - 1) * pageSize
  let data: EsResponse<EsOp>
  if (offset + pageSize > MAX_RESULT_WINDOW && type == null) {
    data = await accountOpsBySequence(filter, offset, pageSize)
  } else {
    data = await esSearchDeep<EsOp>(
      allOpIndexes(),
      {
        size: pageSize,
        track_total_hits: true,
        sort: [{ "block_data.block_time": "desc" }, { operation_id_num: "desc" }],
        query: { bool: { filter } },
        _source: SOURCE,
      },
      offset,
    )
  }
  const rows = rowsFrom(data)
  await hydrateOps(rows)
  const total = esTotal(data)
  return { rows, total: total.value, relation: total.relation }
}

/**
 * Deep pages of one account's full history. `account_history.sequence` counts that
 * account's operations 1..N, so page k is a sequence range and needs no deep paging.
 */
async function accountOpsBySequence(
  filter: Record<string, unknown>[],
  offset: number,
  pageSize: number,
): Promise<EsResponse<EsOp>> {
  const top = await esSearch<{ account_history?: { sequence?: number } }>(allOpIndexes(), {
    size: 1,
    sort: [{ "account_history.sequence": "desc" }],
    query: { bool: { filter } },
    _source: ["account_history.sequence"],
  })
  const newest = Number(top.hits?.hits?.[0]?._source?.account_history?.sequence)
  const upper = newest - offset
  const [data, count] = await Promise.all([
    esSearch<EsOp>(allOpIndexes(), {
      size: pageSize,
      sort: [{ "account_history.sequence": "desc" }],
      query: {
        bool: { filter: [...filter, { range: { "account_history.sequence": { lte: upper, gt: upper - pageSize } } }] },
      },
      _source: SOURCE,
    }),
    esSearch<EsOp>(allOpIndexes(), { size: 0, track_total_hits: true, query: { bool: { filter } } }),
  ])
  if (data.hits) data.hits.total = count.hits?.total
  return data
}

/**
 * Transactions whose id starts with `prefix`. The last two monthly indexes are searched first;
 * when nothing matches and the prefix is at least 8 characters, every index is searched (about 2 s).
 */
export async function searchTxIdPrefix(prefix: string, limit = 5): Promise<string[]> {
  const id = prefix.toLowerCase().replace(/^0x/, "")
  if (!/^[0-9a-f]{4,39}$/.test(id)) return []
  const now = new Date()
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  const run = async (index: string) => {
    const data = await esSearch<{ block_data?: { trx_id?: string } }>(index, {
      size: limit,
      _source: ["block_data.trx_id"],
      query: { prefix: { "block_data.trx_id": id } },
      collapse: { field: "block_data.trx_id.keyword" },
    })
    const ids = (data.hits?.hits ?? []).map((hit) => hit._source?.block_data?.trx_id ?? "").filter(Boolean)
    return [...new Set(ids)]
  }
  try {
    const recent = await run(monthIndexes(start, now))
    if (recent.length || id.length < 8) return recent
    return await run(allOpIndexes())
  } catch (error) {
    if (isIndexUnavailable(error)) return []
    throw error
  }
}

/**
 * Every operation matching `query`, once per operation. The index holds one document per
 * (operation, account), so documents are collapsed on operation_id_num and paged until exhausted.
 */
async function fetchAllOps(index: string, query: unknown): Promise<OpView[]> {
  const PAGE = 500
  const rows: OpView[] = []
  for (let from = 0; from + PAGE <= MAX_RESULT_WINDOW; from += PAGE) {
    const data = await esSearch<EsOp>(index, {
      from,
      size: PAGE,
      query,
      sort: [{ operation_id_num: "asc" }],
      collapse: { field: "operation_id_num" },
      _source: SOURCE,
    })
    const count = data.hits?.hits?.length ?? 0
    rows.push(...rowsFrom(data))
    if (count < PAGE) break
  }
  return rows
}

export async function fetchTransactionOps(trxId: string): Promise<OpView[]> {
  const id = trxId.toLowerCase().replace(/^0x/, "")
  const query = { term: { "block_data.trx_id": id } }
  let data = await fetchAllOps(monthIndex(new Date()), query)
  if (!data.length) data = await fetchAllOps(allOpIndexes(), query)
  const rows = dedupeOps(data)
  await hydrateOps(rows)
  return rows
}

export async function fetchOperation(opId: string): Promise<OpView[]> {
  const numeric = opId.startsWith("1.11.") ? opId.slice(5) : opId
  const data = await esSearch<EsOp>(allOpIndexes(), {
    size: 20,
    query: {
      bool: {
        should: [
          { term: { "account_history.operation_id": opId.startsWith("1.11.") ? opId : `1.11.${numeric}` } },
          { term: { operation_id_num: Number(numeric) } },
        ],
        minimum_should_match: 1,
      },
    },
    sort: [{ "account_history.sequence": "asc" }],
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await hydrateOps(rows)
  return rows
}

export async function fetchBlockOps(blockNum: number, blockTime: string): Promise<OpView[]> {
  const when = Number.isFinite(parseChainTime(blockTime)) ? new Date(parseChainTime(blockTime)) : new Date()
  const rows = dedupeOps(await fetchAllOps(monthIndex(when), { term: { "block_data.block_num": blockNum } }))
  await hydrateOps(rows)
  return rows
}

export type HolderRow = { owner: string; balance: string | number }

export async function fetchHolders(assetId: string, page: number, pageSize = 50): Promise<{
  rows: HolderRow[]
  total: number
  relation: "eq" | "gte"
}> {
  const data = await esSearch<{ owner_?: string; balance?: string | number }>(objectIndex("balance"), {
    from: (page - 1) * pageSize,
    size: pageSize,
    track_total_hits: true,
    query: {
      bool: {
        filter: [{ term: { asset_type: assetId } }, { range: { balance: { gt: 0 } } }],
      },
    },
    sort: [{ balance: "desc" }],
    _source: ["owner_", "balance", "asset_type"],
  })
  const total = esTotal(data)
  return {
    total: total.value,
    relation: total.relation,
    rows: (data.hits?.hits ?? []).map((hit) => ({
      owner: hit._source?.owner_ ?? "",
      balance: hit._source?.balance ?? 0,
    })),
  }
}

export type AuthorityAsset = { id: string; symbol: string; role: "whitelist" | "blacklist" }

export async function fetchAuthorityAssets(accountId: string): Promise<AuthorityAsset[]> {
  const data = await esSearch<{ id?: string; symbol?: string; options?: { whitelist_authorities?: string[]; blacklist_authorities?: string[] } }>(objectIndex("asset"), {
    size: 100,
    _source: ["id", "symbol", "options.whitelist_authorities", "options.blacklist_authorities"],
    query: {
      bool: {
        should: [
          { term: { "options.whitelist_authorities.keyword": accountId } },
          { term: { "options.blacklist_authorities.keyword": accountId } },
        ],
        minimum_should_match: 1,
      },
    },
  })
  const rows: AuthorityAsset[] = []
  for (const hit of data.hits?.hits ?? []) {
    const source = hit._source ?? {}
    const id = source.id || ""
    const symbol = source.symbol || id
    if (!id) continue
    if ((source.options?.whitelist_authorities ?? []).includes(accountId)) rows.push({ id, symbol, role: "whitelist" })
    if ((source.options?.blacklist_authorities ?? []).includes(accountId)) rows.push({ id, symbol, role: "blacklist" })
  }
  return rows.sort((a, b) => a.symbol.localeCompare(b.symbol))
}

export async function fetchWhitelistOps(accountId: string): Promise<OpView[]> {
  const data = await esSearch<EsOp>(allOpIndexes(), {
    size: 40,
    sort: [{ "block_data.block_time": "desc" }, { operation_id_num: "desc" }],
    query: {
      bool: {
        filter: [
          { term: { operation_type: 7 } },
          { term: { "account_history.account": accountId } },
        ],
      },
    },
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await hydrateOps(rows)
  return rows
}

/**
 * Operation fields that can name an asset. Each is matched with a term query on its `.keyword`
 * sub-field (the value is stored verbatim there). Transfers keep their amount under `amount_`
 * in the index; other operations use `amount`.
 */
const ASSET_OP_FIELDS = [
  "amount.asset_id",
  "amount_.asset_id",
  "amount_to_sell.asset_id",
  "min_to_receive.asset_id",
  "asset_to_issue.asset_id",
  "pays.asset_id",
  "receives.asset_id",
  "asset_id",
  "delta_collateral.asset_id",
  "delta_debt.asset_id",
  "amount_to_reserve.asset_id",
  "asset_to_update",
  // Global settlement (18), collateral bids (45), bid execution / revival (46), fee claims (43).
  "asset_to_settle",
  "debt_covered.asset_id",
  "additional_collateral.asset_id",
  "debt.asset_id",
  "collateral.asset_id",
  "amount_to_claim.asset_id",
  // Liquidity pools, same-T funds, credit offers and deals.
  "amount_a.asset_id",
  "amount_b.asset_id",
  "asset_type",
  "borrow_amount.asset_id",
  "repay_amount.asset_id",
].map((field) => `operation_history.op_object.${field}.keyword`)

export type AssetOpPage = {
  rows: OpView[]
  /** operation_id_num to pass as `before` for the next (older) page; null at the end of the index. */
  next: number | null
}

/**
 * One page of operations touching an asset, newest first, older than `before` (an
 * operation_id_num). Paging uses an operation-number cursor instead of `from`, so it is not
 * limited by the 10,000-hit window and reaches the first indexed operation. The recent monthly
 * indexes are searched first and older ones only when the page is still short.
 */
export async function fetchAssetOps(assetId: string, limit = 25, before: number | null = null): Promise<AssetOpPage> {
  const now = new Date()
  const monthsAgo = (n: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1))
  const groups = [
    monthIndexes(monthsAgo(1), now),
    monthIndexes(monthsAgo(13), monthsAgo(2)),
    allOpIndexes(),
  ]
  const should = ASSET_OP_FIELDS.map((field) => ({ term: { [field]: assetId } }))
  const found: OpView[] = []
  let cursor = before
  for (const index of groups) {
    const want = limit + 1 - found.length
    if (want <= 0) break
    const filter: unknown[] = [{ bool: { should, minimum_should_match: 1 } }]
    if (cursor != null) filter.push({ range: { operation_id_num: { lt: cursor } } })
    const data = await esSearch<EsOp>(index, {
      size: want,
      track_total_hits: false,
      sort: [{ operation_id_num: "desc" }],
      query: { bool: { filter } },
      collapse: { field: "operation_id_num" },
      _source: SOURCE,
    })
    const rows = rowsFrom(data)
    found.push(...rows)
    if (rows.length) cursor = rows[rows.length - 1]!.opNum
  }
  const unique = dedupeOps(found)
  const rows = unique.slice(0, limit)
  await hydrateOps(rows)
  return { rows, next: unique.length > limit && rows.length ? rows[rows.length - 1]!.opNum : null }
}

/** Global settlement (18), collateral bid (45) and bid execution that revives the asset (46). */
export const SETTLEMENT_TYPES = [18, 45, 46] as const

/**
 * Every indexed global-settlement, collateral-bid and bid-execution operation for a smart asset,
 * oldest first. Feed-driven black swans have no operation, so they are not in this list.
 */
export async function fetchSettlementHistory(assetId: string): Promise<OpView[]> {
  const query = {
    bool: {
      filter: [
        { terms: { operation_type: [...SETTLEMENT_TYPES] } },
        {
          bool: {
            should: [
              { term: { "operation_history.op_object.asset_to_settle.keyword": assetId } },
              { term: { "operation_history.op_object.debt_covered.asset_id.keyword": assetId } },
              { term: { "operation_history.op_object.debt.asset_id.keyword": assetId } },
            ],
            minimum_should_match: 1,
          },
        },
      ],
    },
  }
  const rows = dedupeOps(await fetchAllOps(allOpIndexes(), query))
  await hydrateOps(rows)
  return rows
}

export type NormalizedFill = {
  id: string
  time: string
  account: string
  pays: Amount
  receives: Amount
  maker: boolean
  price: number
}

export async function fetchEsFills(baseId: string, quoteId: string, limit = 25): Promise<NormalizedFill[]> {
  await resolveAssets([baseId, quoteId])
  const end = new Date()
  const start = new Date(end.getTime() - 40 * 86400000)
  const data = await esSearch<EsOp>(monthIndexes(start, end), {
    size: limit,
    sort: [{ "block_data.block_time": "desc" }],
    query: {
      bool: {
        filter: [{ term: { operation_type: 4 } }],
        should: [
          {
            bool: {
              filter: [
                { term: { "operation_history.op_object.pays.asset_id": baseId } },
                { term: { "operation_history.op_object.receives.asset_id": quoteId } },
              ],
            },
          },
          {
            bool: {
              filter: [
                { term: { "operation_history.op_object.pays.asset_id": quoteId } },
                { term: { "operation_history.op_object.receives.asset_id": baseId } },
              ],
            },
          },
        ],
        minimum_should_match: 1,
      },
    },
    _source: SOURCE,
  })
  return (data.hits?.hits ?? []).map((hit, index) => {
    const op = toOpView(hit._source ?? {}, index)
    const pays = (op.body.pays as Amount) ?? { amount: 0, asset_id: baseId }
    const receives = (op.body.receives as Amount) ?? { amount: 0, asset_id: quoteId }
    return {
      id: op.opId || op.key,
      time: op.time,
      account: typeof op.body.account_id === "string" ? op.body.account_id : op.feePayer,
      pays,
      receives,
      maker: Boolean(op.body.is_maker),
      price: pairPrice(pays, receives, baseId, quoteId),
    }
  })
}

export function pairPrice(pays: Amount, receives: Amount, baseId: string, quoteId: string): number {
  const baseAmt = pays.asset_id === baseId ? pays : receives.asset_id === baseId ? receives : null
  const quoteAmt = pays.asset_id === quoteId ? pays : receives.asset_id === quoteId ? receives : null
  if (!baseAmt || !quoteAmt) return Number.NaN
  const b = toFloat(baseAmt.amount, peekAsset(baseAmt.asset_id)?.precision ?? 0)
  const q = toFloat(quoteAmt.amount, peekAsset(quoteAmt.asset_id)?.precision ?? 0)
  if (!q) return Number.NaN
  return b / q
}

export type ActivityDay = { date: string; ops: number }

/** ES `time_zone` for the user's UTC / Local time setting. */
function esZone(zone: string): string {
  return zone === "UTC" ? "+00:00" : zone
}

/**
 * Operations per calendar day for one account, from the operation index.
 * `start` and `end` are inclusive `YYYY-MM-DD` dates in `zone` (an IANA name or "UTC").
 */
export async function fetchAccountActivityDays(accountId: string, start: string, end: string, zone: string): Promise<ActivityDay[]> {
  const data = await esSearch(allOpIndexes(), {
    size: 0,
    track_total_hits: false,
    query: {
      bool: {
        filter: [
          { term: { "account_history.account": accountId } },
          { range: { "block_data.block_time": { gte: start, lte: end, format: "yyyy-MM-dd", time_zone: esZone(zone) } } },
        ],
      },
    },
    aggs: {
      per_day: {
        date_histogram: { field: "block_data.block_time", calendar_interval: "day", min_doc_count: 1, time_zone: esZone(zone) },
      },
    },
  })
  const buckets = data.aggregations?.per_day?.buckets ?? []
  return buckets.flatMap((bucket) => {
    const date = (bucket.key_as_string ?? "").slice(0, 10)
    return date ? [{ date, ops: bucket.doc_count ?? 0 }] : []
  })
}

/** Calendar years (in `zone`) in which the account has at least one indexed operation. */
export async function fetchAccountActiveYears(accountId: string, zone: string): Promise<number[]> {
  const data = await esSearch(allOpIndexes(), {
    size: 0,
    track_total_hits: false,
    query: { term: { "account_history.account": accountId } },
    aggs: {
      per_year: {
        date_histogram: { field: "block_data.block_time", calendar_interval: "year", min_doc_count: 1, time_zone: esZone(zone) },
      },
    },
  })
  const buckets = data.aggregations?.per_year?.buckets ?? []
  return buckets
    .map((bucket) => Number((bucket.key_as_string ?? "").slice(0, 4)))
    .filter((year) => Number.isFinite(year) && year > 2000)
    .sort((a, b) => b - a)
}

/**
 * Every create, fill, update and cancel of one limit order (1.7.x), oldest first. The node drops
 * the order object once it is filled, canceled or expired; the operation index keeps its history.
 */
export async function fetchOrderHistory(orderId: string, limit = 300): Promise<OpView[]> {
  const data = await esSearch<EsOp>(allOpIndexes(), {
    size: limit,
    track_total_hits: false,
    query: {
      bool: {
        filter: [{ terms: { operation_type: [1, 2, 4, 77] } }],
        should: [
          { term: { "operation_history.operation_result_object.data_string.keyword": orderId } },
          { term: { "operation_history.op_object.order_id.keyword": orderId } },
          { term: { "operation_history.op_object.order.keyword": orderId } },
        ],
        minimum_should_match: 1,
      },
    },
    collapse: { field: "operation_id_num" },
    sort: [{ operation_id_num: "asc" }],
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await hydrateOps(rows)
  return rows
}

export type FeedWindow = "1d" | "7d" | "30d" | "1y"

export const FEED_WINDOWS: FeedWindow[] = ["1d", "7d", "30d", "1y"]

const FEED_WINDOW_SPEC: Record<FeedWindow, { ms: number; interval: string }> = {
  "1d": { ms: 86400000, interval: "1h" },
  "7d": { ms: 7 * 86400000, interval: "4h" },
  "30d": { ms: 30 * 86400000, interval: "1d" },
  "1y": { ms: 365 * 86400000, interval: "7d" },
}

export type FeedBucket = { time: string; median: number; low: number; high: number; count: number; cer: number | null }

/** Start of the selected feed window and the matching market-history bucket width in seconds. */
export function feedWindowRange(window: FeedWindow): { start: Date; end: Date; bucketSec: number } {
  const end = new Date()
  const spec = FEED_WINDOW_SPEC[window]
  const bucketSec = { "1d": 3600, "7d": 14400, "30d": 86400, "1y": 604800 }[window]
  return { start: new Date(end.getTime() - spec.ms), end, bucketSec }
}

/** Raw units of the other asset per raw unit of this asset, whichever way the price was published. */
function feedPriceScript(field: "settlement_price" | "core_exchange_rate"): string {
  const path = `operation_history.op_object.feed.${field}`
  return [
    `def b=doc['${path}.base.amount'];`,
    `def q=doc['${path}.quote.amount'];`,
    "if (b.size()==0 || q.size()==0) return null;",
    "double ba=b.value; double qa=q.value; if (ba<=0 || qa<=0) return null;",
    `def id=doc['${path}.base.asset_id.keyword'];`,
    "if (id.size()!=0 && id.value==params.asset) return qa/ba; return ba/qa;",
  ].join(" ")
}

const FEED_PRICE_SCRIPT = feedPriceScript("settlement_price")
const CER_PRICE_SCRIPT = feedPriceScript("core_exchange_rate")

function feedFilter(assetId: string, start: Date): unknown[] {
  return [
    { term: { operation_type: 19 } },
    { term: { "operation_history.op_object.asset_id.keyword": assetId } },
    { range: { "block_data.block_time": { gte: start.toISOString().slice(0, 19) } } },
  ]
}

/**
 * Feed prices of one smart asset over a recent window, bucketed in Elasticsearch so a busy asset
 * (1.3.113 has millions of feeds) never pulls raw rows. Prices are in the backing asset per
 * 1 unit of this asset; `scale` converts raw units (10^(assetPrecision - backingPrecision)).
 */
export async function fetchFeedHistory(assetId: string, window: FeedWindow, scale: number): Promise<{ buckets: FeedBucket[]; total: number; publishers: number }> {
  const spec = FEED_WINDOW_SPEC[window]
  const end = new Date()
  const start = new Date(end.getTime() - spec.ms)
  const script = { source: FEED_PRICE_SCRIPT, params: { asset: assetId } }
  const cerScript = { source: CER_PRICE_SCRIPT, params: { asset: assetId } }
  const data = await esSearch<never>(monthIndexes(start, end), {
    size: 0,
    track_total_hits: false,
    query: { bool: { filter: feedFilter(assetId, start) } },
    aggs: {
      ops: { cardinality: { field: "operation_id_num" } },
      publishers: { cardinality: { field: "operation_history.op_object.publisher.keyword" } },
      per: {
        date_histogram: { field: "block_data.block_time", fixed_interval: spec.interval, min_doc_count: 1 },
        aggs: {
          mid: { percentiles: { percents: [50], script } },
          lo: { min: { script } },
          hi: { max: { script } },
          cer: { percentiles: { percents: [50], script: cerScript } },
          n: { cardinality: { field: "operation_id_num" } },
        },
      },
    },
  })
  type Agg = {
    ops?: { value?: number }
    publishers?: { value?: number }
    per?: { buckets?: Array<{ key_as_string?: string; mid?: { values?: Record<string, number | null> }; lo?: { value?: number | null }; hi?: { value?: number | null }; cer?: { values?: Record<string, number | null> }; n?: { value?: number } }> }
  }
  const aggs = data.aggregations as unknown as Agg | undefined
  const buckets = (aggs?.per?.buckets ?? []).flatMap((bucket) => {
    const median = Number(bucket.mid?.values?.["50.0"])
    const low = Number(bucket.lo?.value)
    const high = Number(bucket.hi?.value)
    const cerRaw = Number(bucket.cer?.values?.["50.0"])
    if (!bucket.key_as_string || !Number.isFinite(median) || median <= 0) return []
    return [{
      time: bucket.key_as_string.slice(0, 19),
      median: median * scale,
      low: low * scale,
      high: high * scale,
      count: bucket.n?.value ?? 0,
      cer: Number.isFinite(cerRaw) && cerRaw > 0 ? cerRaw * scale : null,
    }]
  })
  return { buckets, total: Number(aggs?.ops?.value ?? 0), publishers: Number(aggs?.publishers?.value ?? 0) }
}

/** One page of the newest publish-feed operations of an asset inside the same window. */
export async function fetchFeedOps(assetId: string, window: FeedWindow, page: number, pageSize = 25): Promise<OpPage> {
  const spec = FEED_WINDOW_SPEC[window]
  const end = new Date()
  const start = new Date(end.getTime() - spec.ms)
  const from = Math.min((page - 1) * pageSize, MAX_RESULT_WINDOW - pageSize)
  const data = await esSearch<EsOp>(monthIndexes(start, end), {
    from,
    size: pageSize,
    track_total_hits: MAX_RESULT_WINDOW,
    sort: [{ "block_data.block_time": "desc" }, { operation_id_num: "desc" }],
    query: { bool: { filter: feedFilter(assetId, start) } },
    collapse: { field: "operation_id_num" },
    _source: SOURCE,
  })
  const rows = dedupeOps(rowsFrom(data))
  await hydrateOps(rows)
  const total = esTotal(data)
  return { rows, total: Math.min(total.value, MAX_RESULT_WINDOW), relation: total.value >= MAX_RESULT_WINDOW ? "gte" : total.relation }
}
