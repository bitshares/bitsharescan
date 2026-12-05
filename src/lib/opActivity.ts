import { accountLabel, peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import { esSearch, yearOpIndexes } from "./es.ts"
import { rangeWindow, yearBounds, type RangeId } from "./esRange.ts"
import { toFloat } from "./format.ts"
import { currentNetwork, coreSymbol } from "./network.ts"

const CARD = { precision_threshold: 40000 }
const CORE = "1.3.0"
// An operation is indexed once per impacted account. Keep only the copy filed under the fee payer.
const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}
const PAYER_FIELD = "operation_history.fee_payer.keyword"
const OBJ = "operation_history.op_object"
// Elasticsearch renames the vesting_balance_withdraw fields to `amount_` / `owner_` (they clash with another type's mapping).
const VEST_AMT = `${OBJ}.amount_.amount`
const VEST_ASSET = `${OBJ}.amount_.asset_id.keyword`
const BURN_AMT = `${OBJ}.amount_to_reserve.amount`
const BURN_ASSET = `${OBJ}.amount_to_reserve.asset_id.keyword`
const FEED_ASSET = `${OBJ}.asset_id.keyword`

export type OpDay = {
  date: string
  vesting: number
  vestingOwners: number
  vestingCore: number
  orderUpdates: number
  orderUpdaters: number
  proposalsCreated: number
  proposalsUpdated: number
  proposers: number
  burns: number
  burners: number
  feeds: number
  publishers: number
}

export type CountRow = { id: string; name: string; count: number; amount?: number }
export type BurnRow = { id: string; symbol: string; precision: number; count: number; burners: number; amount: number }
export type PublisherRow = {
  id: string
  name: string
  feeds: number
  assets: number
  activeDays: number
  totalDays: number
  lastFeed: string
  weekHours: number | null
}

export type OpActivity = {
  range: RangeId
  bucket: "day" | "month"
  /** The tables cover the past year when the range is All. */
  tablesRange: RangeId
  start: string
  end: string
  days: OpDay[]
  topUpdaters: CountRow[]
  topWithdrawers: CountRow[]
  burnedAssets: BurnRow[]
  topProposers: CountRow[]
  publishers: PublisherRow[]
  coreSymbol: string
}

type Num = { value?: number }
type DayBucket = {
  key_as_string?: string
  v33?: { doc_count?: number; owners?: Num; core?: { amt?: Num } }
  v77?: { doc_count?: number; users?: Num }
  v22?: { doc_count?: number; users?: Num }
  v23?: { doc_count?: number; users?: Num }
  v15?: { doc_count?: number; users?: Num }
  users?: Num
}
type FeedBucket = { key_as_string?: string; doc_count?: number; users?: Num }
type TermBucket = {
  key?: string
  doc_count?: number
  amt?: Num
  users?: Num
  core?: { amt?: Num }
  assets?: Num
  last?: { value_as_string?: string }
  days?: { buckets?: unknown[] }
}

function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index] as T)
    }
  }
  return Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker())).then(() => out)
}

function windowFilter(start: Date, end: Date) {
  return { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } }
}

function isMissingIndex(error: unknown) {
  return /index_not_found|no such index/i.test(error instanceof Error ? error.message : "")
}

async function overWindow<T>(
  range: RangeId,
  run: (index: string, start: Date, end: Date, interval: "day" | "month") => Promise<T>,
): Promise<T[]> {
  const window = rangeWindow(range)
  if (range !== "all") return [await run(window.index, window.start, window.end, window.interval)]
  const firstYear = currentNetwork() === "testnet" ? 2016 : 2015
  const years: number[] = []
  for (let year = firstYear; year <= window.end.getUTCFullYear(); year += 1) years.push(year)
  const rows = await mapPool(years, 3, async (year) => {
    const bounds = yearBounds(year, window.start, window.end)
    try {
      return await run(yearOpIndexes(year), bounds.start, bounds.end, window.interval)
    } catch (error) {
      if (isMissingIndex(error)) return null
      throw error
    }
  })
  return rows.filter((row): row is T => row != null)
}

const filterWith = (type: number, aggs: Record<string, unknown>) => ({ filter: { term: { operation_type: type } }, aggs })
const users = { cardinality: { field: PAYER_FIELD, ...CARD } }
const coreSum = (assetField: string, amountField: string) => ({
  filter: { term: { [assetField]: CORE } },
  aggs: { amt: { sum: { field: amountField } } },
})

async function dailyRows(range: RangeId): Promise<{ rows: OpDay[]; bucket: "day" | "month" }> {
  const window = rangeWindow(range)
  const parts = await overWindow(range, async (index, start, end, interval) => {
    const common = { size: 0, track_total_hits: false }
    const histogram = { field: "block_data.block_time", calendar_interval: interval, format: "yyyy-MM-dd", min_doc_count: 0 }
    const [small, feeds] = await Promise.all([
      esSearch<unknown>(index, {
        ...common,
        query: { bool: { filter: [windowFilter(start, end), { terms: { operation_type: [33, 77, 22, 23, 15] } }, PAYER] } },
        aggs: {
          d: {
            date_histogram: histogram,
            aggs: {
              v33: filterWith(33, { owners: users, core: coreSum(VEST_ASSET, VEST_AMT) }),
              v77: filterWith(77, { users }),
              v22: filterWith(22, { users }),
              v23: filterWith(23, { users }),
              v15: filterWith(15, { users }),
            },
          },
        },
      }),
      esSearch<unknown>(index, {
        ...common,
        query: { bool: { filter: [windowFilter(start, end), { term: { operation_type: 19 } }, PAYER] } },
        aggs: { d: { date_histogram: histogram, aggs: { users } } },
      }),
    ])
    const feedMap = new Map<string, FeedBucket>()
    for (const bucket of ((feeds.aggregations?.d as { buckets?: FeedBucket[] } | undefined)?.buckets ?? [])) {
      if (bucket.key_as_string) feedMap.set(bucket.key_as_string, bucket)
    }
    const buckets = ((small.aggregations?.d as { buckets?: DayBucket[] } | undefined)?.buckets ?? [])
    return buckets.map((bucket): OpDay => {
      const date = bucket.key_as_string ?? ""
      const feed = feedMap.get(date)
      return {
        date,
        vesting: bucket.v33?.doc_count ?? 0,
        vestingOwners: Math.round(bucket.v33?.owners?.value ?? 0),
        vestingCore: (bucket.v33?.core?.amt?.value ?? 0) / 10 ** 5,
        orderUpdates: bucket.v77?.doc_count ?? 0,
        orderUpdaters: Math.round(bucket.v77?.users?.value ?? 0),
        proposalsCreated: bucket.v22?.doc_count ?? 0,
        proposalsUpdated: bucket.v23?.doc_count ?? 0,
        proposers: Math.round(Math.max(bucket.v22?.users?.value ?? 0, bucket.v23?.users?.value ?? 0)),
        burns: bucket.v15?.doc_count ?? 0,
        burners: Math.round(bucket.v15?.users?.value ?? 0),
        feeds: feed?.doc_count ?? 0,
        publishers: Math.round(feed?.users?.value ?? 0),
      }
    })
  })
  const rows = parts.flat().filter((row) => row.date).sort((a, b) => a.date.localeCompare(b.date))
  return { rows, bucket: window.interval }
}

async function termRows(
  tablesRange: RangeId,
  query: { type: number; extra?: unknown[] },
  aggs: Record<string, unknown>,
  field: string,
  size: number,
  order?: Record<string, "desc">,
) {
  const window = rangeWindow(tablesRange)
  const data = await esSearch<unknown>(window.index, {
    size: 0,
    track_total_hits: false,
    query: {
      bool: {
        filter: [windowFilter(window.start, window.end), { term: { operation_type: query.type } }, PAYER, ...(query.extra ?? [])],
      },
    },
    aggs: { t: { terms: { field, size, ...(order ? { order } : {}) }, aggs } },
  })
  return ((data.aggregations?.t as { buckets?: TermBucket[] } | undefined)?.buckets ?? [])
}

async function publisherRows(tablesRange: RangeId): Promise<PublisherRow[]> {
  const window = rangeWindow(tablesRange)
  const totalDays = Math.max(1, Math.round((window.end.getTime() - window.start.getTime()) / 86400000))
  const buckets = await termRows(
    tablesRange,
    { type: 19 },
    {
      days: { date_histogram: { field: "block_data.block_time", calendar_interval: "day", min_doc_count: 1 } },
      assets: { cardinality: { field: FEED_ASSET, ...CARD } },
      last: { max: { field: "block_data.block_time" } },
    },
    PAYER_FIELD,
    40,
  )
  // Hourly coverage over the past seven full days, so a publisher that only misses a few hours still shows it.
  // The query runs up to now so "last feed" is current; coverage only counts the full days.
  const weekEnd = window.end
  const weekStart = new Date(Math.floor(weekEnd.getTime() / 86400000) * 86400000 - 6 * 86400000)
  const ids = buckets.map((bucket) => String(bucket.key))
  const week = new Map<string, number>()
  const latest = new Map<string, string>()
  if (ids.length) {
    const data = await esSearch<unknown>(rangeWindow("1m").index, {
      size: 0,
      track_total_hits: false,
      query: {
        bool: { filter: [{ range: { "block_data.block_time": { gte: weekStart.toISOString() } } }, { term: { operation_type: 19 } }, { terms: { [PAYER_FIELD]: ids } }, PAYER] },
      },
      aggs: {
        t: {
          terms: { field: PAYER_FIELD, size: ids.length },
          aggs: {
            last: { max: { field: "block_data.block_time" } },
            full: {
              filter: windowFilter(weekStart, weekEnd),
              aggs: { hours: { date_histogram: { field: "block_data.block_time", calendar_interval: "hour", min_doc_count: 1 } } },
            },
          },
        },
      },
    })
    const hours = Math.max(1, Math.round((weekEnd.getTime() - weekStart.getTime()) / 3600000))
    for (const bucket of ((data.aggregations?.t as { buckets?: Array<TermBucket & { full?: { hours?: { buckets?: unknown[] } } }> } | undefined)?.buckets ?? [])) {
      const active = bucket.full?.hours?.buckets?.length ?? 0
      week.set(String(bucket.key), Math.min(1, active / hours))
      if (bucket.last?.value_as_string) latest.set(String(bucket.key), bucket.last.value_as_string)
    }
  }
  await resolveAccounts(ids)
  return buckets.map((bucket) => {
    const id = String(bucket.key)
    return {
      id,
      name: accountLabel(id),
      feeds: bucket.doc_count ?? 0,
      assets: Math.round(bucket.assets?.value ?? 0),
      activeDays: bucket.days?.buckets?.length ?? 0,
      totalDays,
      lastFeed: latest.get(id) ?? bucket.last?.value_as_string ?? "",
      weekHours: ids.length ? week.get(id) ?? 0 : null,
    }
  })
}

export async function fetchOpActivity(range: RangeId): Promise<OpActivity> {
  const window = rangeWindow(range)
  const tablesRange: RangeId = range === "all" ? "1y" : range
  const [daily, updaters, withdrawers, burned, proposers, publishers] = await Promise.all([
    dailyRows(range),
    termRows(tablesRange, { type: 77 }, {}, PAYER_FIELD, 10),
    termRows(tablesRange, { type: 33, extra: [{ term: { [VEST_ASSET]: CORE } }] }, { amt: { sum: { field: VEST_AMT } } }, PAYER_FIELD, 10, { amt: "desc" }),
    termRows(
      tablesRange,
      { type: 15 },
      { users, amt: { sum: { field: BURN_AMT } } },
      BURN_ASSET,
      12,
    ),
    termRows(tablesRange, { type: 22 }, {}, PAYER_FIELD, 10),
    publisherRows(tablesRange),
  ])
  const accountIds = [...updaters, ...withdrawers, ...proposers].map((bucket) => String(bucket.key))
  const assetIds = burned.map((bucket) => String(bucket.key))
  await Promise.all([resolveAccounts(accountIds), resolveAssets(assetIds)])
  const countRows = (buckets: TermBucket[], withAmount = false): CountRow[] =>
    buckets.map((bucket) => ({
      id: String(bucket.key),
      name: accountLabel(String(bucket.key)),
      count: bucket.doc_count ?? 0,
      ...(withAmount ? { amount: (bucket.amt?.value ?? 0) / 10 ** 5 } : {}),
    }))
  const burnedAssets = burned
    .map((bucket): BurnRow => {
      const id = String(bucket.key)
      const asset = peekAsset(id)
      const precision = asset?.precision ?? 5
      return {
        id,
        symbol: asset?.symbol ?? id,
        precision,
        count: bucket.doc_count ?? 0,
        burners: Math.round(bucket.users?.value ?? 0),
        amount: toFloat(bucket.amt?.value ?? 0, precision),
      }
    })
    .sort((a, b) => b.count - a.count)
  return {
    range,
    bucket: daily.bucket,
    tablesRange,
    start: window.start.toISOString(),
    end: window.end.toISOString(),
    days: daily.rows,
    topUpdaters: countRows(updaters),
    topWithdrawers: countRows(withdrawers, true),
    burnedAssets,
    topProposers: countRows(proposers),
    publishers,
    coreSymbol: coreSymbol(),
  }
}
