import { accountLabel, peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import { IndexUnavailable, esSearch, yearOpIndexes } from "./es.ts"
import { rangeWindow, yearBounds, type RangeId } from "./esRange.ts"
import { toFloat } from "./format.ts"
import { currentNetwork, networkHasEs } from "./network.ts"

const CARD = { precision_threshold: 40000 }
const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}

const DEBT_ASSET = "operation_history.op_object.delta_debt.asset_id.keyword"
const DEBT_AMT = "operation_history.op_object.delta_debt.amount"
const COLL_ASSET = "operation_history.op_object.delta_collateral.asset_id.keyword"
const COLL_AMT = "operation_history.op_object.delta_collateral.amount"
const FUNDER = "operation_history.op_object.funding_account.keyword"

export type CountPoint = { date: string; borrow: number; repay: number; collateralOnly: number }
export type AmountPoint = { date: string; borrow: number; repay: number; collateralAdded: number; collateralWithdrawn: number }

export type AssetActivity = {
  id: string
  symbol: string
  precision: number
  updates: number
  borrowCount: number
  repayCount: number
  collateralOnly: number
  borrowAmount: number
  repayAmount: number
}

export type MarginMover = {
  id: string
  name: string
  updates: number
  borrowCount: number
  repayCount: number
  borrowAmount: number
  repayAmount: number
}

export type MarginActivity = {
  range: RangeId
  bucket: "day" | "month"
  start: string
  end: string
  totalUpdates: number
  borrowCount: number
  repayCount: number
  collateralOnly: number
  counts: CountPoint[]
  assets: AssetActivity[]
  selectedAssetId: string
  selectedSymbol: string
  selectedPrecision: number
  collateralSymbol: string
  amounts: AmountPoint[]
  movers: MarginMover[]
}

type FilterBucket = { doc_count?: number; ops?: { value?: number }; amt?: { value?: number } }
type DayBucket = {
  key_as_string?: string
  doc_count?: number
  ops?: { value?: number }
  borrow?: FilterBucket
  repay?: FilterBucket
  zero?: FilterBucket
  addc?: FilterBucket
  subc?: FilterBucket
}
type AssetBucket = {
  key?: string
  doc_count?: number
  ops?: { value?: number }
  borrow?: FilterBucket
  repay?: FilterBucket
  zero?: FilterBucket
}
type MoverBucket = AssetBucket
type CollBucket = { key?: string; doc_count?: number }

function signedSum(bucket: FilterBucket | undefined) {
  return Math.abs(bucket?.amt?.value ?? 0)
}

function countOf(bucket: FilterBucket | undefined) {
  return Math.round(bucket?.ops?.value ?? bucket?.doc_count ?? 0)
}

const sideAggs = {
  borrow: {
    filter: { range: { [DEBT_AMT]: { gt: 0 } } },
    aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } }, amt: { sum: { field: DEBT_AMT } } },
  },
  repay: {
    filter: { range: { [DEBT_AMT]: { lt: 0 } } },
    aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } }, amt: { sum: { field: DEBT_AMT } } },
  },
  zero: {
    filter: { term: { [DEBT_AMT]: 0 } },
    aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } } },
  },
}

const amountAggs = {
  ...sideAggs,
  addc: {
    filter: { range: { [COLL_AMT]: { gt: 0 } } },
    aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } }, amt: { sum: { field: COLL_AMT } } },
  },
  subc: {
    filter: { range: { [COLL_AMT]: { lt: 0 } } },
    aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } }, amt: { sum: { field: COLL_AMT } } },
  },
}

function type3Filter(extra: unknown[] = []) {
  return {
    bool: {
      filter: [
        { term: { operation_type: 3 } },
        PAYER,
        ...extra,
      ],
    },
  }
}

async function searchRange(
  index: string,
  start: Date,
  end: Date,
  extra: unknown[],
  aggs: Record<string, unknown>,
) {
  return esSearch<unknown>(index, {
    size: 0,
    track_total_hits: false,
    query: {
      bool: {
        filter: [
          { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } },
          ...((type3Filter(extra) as { bool: { filter: unknown[] } }).bool.filter),
        ],
      },
    },
    aggs,
  })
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
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return out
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
      const message = error instanceof Error ? error.message : ""
      if (/index_not_found|no such index/i.test(message)) return null
      throw error
    }
  })
  return rows.filter((row): row is T => row != null)
}

function mergeCounts(parts: CountPoint[][]): CountPoint[] {
  const map = new Map<string, CountPoint>()
  for (const part of parts) {
    for (const point of part) {
      const prev = map.get(point.date)
      if (!prev) map.set(point.date, { ...point })
      else {
        prev.borrow += point.borrow
        prev.repay += point.repay
        prev.collateralOnly += point.collateralOnly
      }
    }
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date))
}

function mergeAmounts(parts: AmountPoint[][]): AmountPoint[] {
  const map = new Map<string, AmountPoint>()
  for (const part of parts) {
    for (const point of part) {
      const prev = map.get(point.date)
      if (!prev) map.set(point.date, { ...point })
      else {
        prev.borrow += point.borrow
        prev.repay += point.repay
        prev.collateralAdded += point.collateralAdded
        prev.collateralWithdrawn += point.collateralWithdrawn
      }
    }
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date))
}

function countsFromBuckets(buckets: DayBucket[] | undefined): CountPoint[] {
  return (buckets ?? [])
    .map((bucket) => ({
      date: (bucket.key_as_string ?? "").slice(0, 10),
      borrow: countOf(bucket.borrow),
      repay: countOf(bucket.repay),
      collateralOnly: countOf(bucket.zero),
    }))
    .filter((point) => point.date)
}

function amountsFromBuckets(buckets: DayBucket[] | undefined, debtPrecision: number, collPrecision: number): AmountPoint[] {
  return (buckets ?? [])
    .map((bucket) => ({
      date: (bucket.key_as_string ?? "").slice(0, 10),
      borrow: toFloat(signedSum(bucket.borrow), debtPrecision) ?? 0,
      repay: toFloat(signedSum(bucket.repay), debtPrecision) ?? 0,
      collateralAdded: toFloat(signedSum(bucket.addc), collPrecision) ?? 0,
      collateralWithdrawn: toFloat(signedSum(bucket.subc), collPrecision) ?? 0,
    }))
    .filter((point) => point.date)
}

export async function fetchMarginActivity(range: RangeId, assetId?: string): Promise<MarginActivity> {
  if (!networkHasEs()) throw new IndexUnavailable()
  const window = rangeWindow(range)
  const overviewParts = await overWindow(range, async (index, start, end, interval) => {
    const data = await searchRange(index, start, end, [], {
      ops: { cardinality: { field: "operation_id_num", ...CARD } },
      borrow: sideAggs.borrow,
      repay: sideAggs.repay,
      zero: sideAggs.zero,
      per_day: {
        date_histogram: {
          field: "block_data.block_time",
          calendar_interval: interval,
          min_doc_count: 0,
          extended_bounds: { min: start.toISOString(), max: end.toISOString() },
        },
        aggs: { borrow: sideAggs.borrow, repay: sideAggs.repay, zero: sideAggs.zero },
      },
      assets: {
        terms: { field: DEBT_ASSET, size: 20, order: { ops: "desc" } },
        aggs: {
          ops: { cardinality: { field: "operation_id_num", ...CARD } },
          borrow: sideAggs.borrow,
          repay: sideAggs.repay,
          zero: sideAggs.zero,
        },
      },
    })
    const aggs = (data.aggregations ?? {}) as {
      ops?: { value?: number }
      borrow?: FilterBucket
      repay?: FilterBucket
      zero?: FilterBucket
      per_day?: { buckets?: DayBucket[] }
      assets?: { buckets?: AssetBucket[] }
    }
    return {
      totalUpdates: Math.round(aggs.ops?.value ?? 0),
      borrowCount: countOf(aggs.borrow),
      repayCount: countOf(aggs.repay),
      collateralOnly: countOf(aggs.zero),
      counts: countsFromBuckets(aggs.per_day?.buckets),
      assets: aggs.assets?.buckets ?? [],
    }
  })

  const counts = mergeCounts(overviewParts.map((part) => part.counts))
  const totalUpdates = overviewParts.reduce((sum, part) => sum + part.totalUpdates, 0)
  const borrowCount = overviewParts.reduce((sum, part) => sum + part.borrowCount, 0)
  const repayCount = overviewParts.reduce((sum, part) => sum + part.repayCount, 0)
  const collateralOnly = overviewParts.reduce((sum, part) => sum + part.collateralOnly, 0)

  const assetMap = new Map<string, AssetBucket>()
  for (const part of overviewParts) {
    for (const bucket of part.assets) {
      const id = String(bucket.key ?? "")
      if (!id) continue
      const prev = assetMap.get(id)
      if (!prev) assetMap.set(id, { ...bucket, borrow: { ...bucket.borrow }, repay: { ...bucket.repay }, zero: { ...bucket.zero } })
      else {
        prev.doc_count = (prev.doc_count ?? 0) + (bucket.doc_count ?? 0)
        prev.ops = { value: (prev.ops?.value ?? 0) + (bucket.ops?.value ?? 0) }
        prev.borrow = {
          doc_count: (prev.borrow?.doc_count ?? 0) + (bucket.borrow?.doc_count ?? 0),
          ops: { value: (prev.borrow?.ops?.value ?? 0) + (bucket.borrow?.ops?.value ?? 0) },
          amt: { value: (prev.borrow?.amt?.value ?? 0) + (bucket.borrow?.amt?.value ?? 0) },
        }
        prev.repay = {
          doc_count: (prev.repay?.doc_count ?? 0) + (bucket.repay?.doc_count ?? 0),
          ops: { value: (prev.repay?.ops?.value ?? 0) + (bucket.repay?.ops?.value ?? 0) },
          amt: { value: (prev.repay?.amt?.value ?? 0) + (bucket.repay?.amt?.value ?? 0) },
        }
        prev.zero = {
          doc_count: (prev.zero?.doc_count ?? 0) + (bucket.zero?.doc_count ?? 0),
          ops: { value: (prev.zero?.ops?.value ?? 0) + (bucket.zero?.ops?.value ?? 0) },
        }
      }
    }
  }

  const assetIds = [...assetMap.keys()]
  await resolveAssets(assetIds)
  const assets: AssetActivity[] = assetIds
    .map((id) => {
      const bucket = assetMap.get(id)!
      const asset = peekAsset(id)
      const precision = asset?.precision ?? 0
      return {
        id,
        symbol: asset?.symbol ?? id,
        precision,
        updates: Math.round(bucket.ops?.value ?? bucket.doc_count ?? 0),
        borrowCount: countOf(bucket.borrow),
        repayCount: countOf(bucket.repay),
        collateralOnly: countOf(bucket.zero),
        borrowAmount: toFloat(signedSum(bucket.borrow), precision) ?? 0,
        repayAmount: toFloat(signedSum(bucket.repay), precision) ?? 0,
      }
    })
    .sort((a, b) => b.updates - a.updates || a.symbol.localeCompare(b.symbol))

  const selectedAssetId = assetId && assetMap.has(assetId) ? assetId : (assets[0]?.id ?? "")
  const selected = assets.find((row) => row.id === selectedAssetId)
  const selectedPrecision = selected?.precision ?? peekAsset(selectedAssetId)?.precision ?? 0

  let amounts: AmountPoint[] = []
  let movers: MarginMover[] = []
  let collateralSymbol = "BTS"

  if (selectedAssetId) {
    const detailParts = await overWindow(range, async (index, start, end, interval) => {
      const data = await searchRange(index, start, end, [{ term: { [DEBT_ASSET]: selectedAssetId } }], {
        per_day: {
          date_histogram: {
            field: "block_data.block_time",
            calendar_interval: interval,
            min_doc_count: 0,
            extended_bounds: { min: start.toISOString(), max: end.toISOString() },
          },
          aggs: amountAggs,
        },
        coll_assets: { terms: { field: COLL_ASSET, size: 3 } },
        movers: {
          terms: { field: FUNDER, size: 25, order: { ops: "desc" } },
          aggs: {
            ops: { cardinality: { field: "operation_id_num", ...CARD } },
            borrow: sideAggs.borrow,
            repay: sideAggs.repay,
          },
        },
      })
      const aggs = (data.aggregations ?? {}) as {
        per_day?: { buckets?: DayBucket[] }
        coll_assets?: { buckets?: CollBucket[] }
        movers?: { buckets?: MoverBucket[] }
      }
      return {
        days: aggs.per_day?.buckets ?? [],
        coll: aggs.coll_assets?.buckets ?? [],
        movers: aggs.movers?.buckets ?? [],
      }
    })

    const collMap = new Map<string, number>()
    for (const part of detailParts) {
      for (const bucket of part.coll) {
        const id = String(bucket.key ?? "")
        if (!id) continue
        collMap.set(id, (collMap.get(id) ?? 0) + (bucket.doc_count ?? 0))
      }
    }
    const collateralId = [...collMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "1.3.0"
    await resolveAssets([collateralId])
    const collPrecision = peekAsset(collateralId)?.precision ?? 5
    collateralSymbol = peekAsset(collateralId)?.symbol ?? collateralId
    amounts = mergeAmounts(detailParts.map((part) => amountsFromBuckets(part.days, selectedPrecision, collPrecision)))

    const moverMap = new Map<string, MoverBucket>()
    for (const part of detailParts) {
      for (const bucket of part.movers) {
        const id = String(bucket.key ?? "")
        if (!id) continue
        const prev = moverMap.get(id)
        if (!prev) moverMap.set(id, { ...bucket })
        else {
          prev.doc_count = (prev.doc_count ?? 0) + (bucket.doc_count ?? 0)
          prev.ops = { value: (prev.ops?.value ?? 0) + (bucket.ops?.value ?? 0) }
          prev.borrow = {
            doc_count: (prev.borrow?.doc_count ?? 0) + (bucket.borrow?.doc_count ?? 0),
            ops: { value: (prev.borrow?.ops?.value ?? 0) + (bucket.borrow?.ops?.value ?? 0) },
            amt: { value: (prev.borrow?.amt?.value ?? 0) + (bucket.borrow?.amt?.value ?? 0) },
          }
          prev.repay = {
            doc_count: (prev.repay?.doc_count ?? 0) + (bucket.repay?.doc_count ?? 0),
            ops: { value: (prev.repay?.ops?.value ?? 0) + (bucket.repay?.ops?.value ?? 0) },
            amt: { value: (prev.repay?.amt?.value ?? 0) + (bucket.repay?.amt?.value ?? 0) },
          }
        }
      }
    }
    const moverIds = [...moverMap.keys()]
    await resolveAccounts(moverIds)
    movers = moverIds
      .map((id) => {
        const bucket = moverMap.get(id)!
        return {
          id,
          name: accountLabel(id),
          updates: Math.round(bucket.ops?.value ?? bucket.doc_count ?? 0),
          borrowCount: countOf(bucket.borrow),
          repayCount: countOf(bucket.repay),
          borrowAmount: toFloat(signedSum(bucket.borrow), selectedPrecision) ?? 0,
          repayAmount: toFloat(signedSum(bucket.repay), selectedPrecision) ?? 0,
        }
      })
      .sort((a, b) => b.updates - a.updates || a.name.localeCompare(b.name))
  }

  return {
    range,
    bucket: window.interval,
    start: window.start.toISOString(),
    end: window.end.toISOString(),
    totalUpdates,
    borrowCount,
    repayCount,
    collateralOnly,
    counts,
    assets,
    selectedAssetId,
    selectedSymbol: selected?.symbol ?? selectedAssetId,
    selectedPrecision,
    collateralSymbol,
    amounts,
    movers,
  }
}
