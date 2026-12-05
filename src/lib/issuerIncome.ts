import { peekAsset, resolveAssets } from "./directory.ts"
import { allOpIndexes, esSearch, monthIndexes } from "./es.ts"
import { formatRaw, toFloat } from "./format.ts"
import { networkHasEs } from "./network.ts"
import { db } from "./node.ts"

const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}

export type IssuerIncomePoint = { date: string; issued: number; reserved: number; feesClaimed: number }

export type IssuerIncomeSeries = {
  assetId: string
  symbol: string
  precision: number
  points: IssuerIncomePoint[]
  currentSupply: number
  feePool: number
  accumulatedFees: number
  note: string | null
}

/** Daily issue / reserve / claim_fees for one asset over the last `days` days (UTC), from Elasticsearch. */
export async function fetchIssuerIncome(assetIdOrSymbol: string, days = 90): Promise<IssuerIncomeSeries> {
  const asset = await resolveOne(assetIdOrSymbol)
  if (!networkHasEs()) {
    return emptySeries(asset, "This network has no public operation index.")
  }
  const end = new Date()
  const start = new Date(end.getTime() - days * 86400_000)
  const index = monthIndexes(start, end)
  const assetId = asset.id

  const [issued, reserved, claimed, dyn] = await Promise.all([
    dailyAmount(index, start, end, 14, "operation_history.op_object.asset_to_issue.asset_id.keyword", "operation_history.op_object.asset_to_issue.amount", assetId),
    dailyAmount(index, start, end, 15, "operation_history.op_object.amount_to_reserve.asset_id.keyword", "operation_history.op_object.amount_to_reserve.amount", assetId),
    dailyAmount(index, start, end, 43, "operation_history.op_object.amount_to_claim.asset_id.keyword", "operation_history.op_object.amount_to_claim.amount", assetId),
    asset.dynamic_asset_data_id
      ? db<Array<{ current_supply?: string | number; fee_pool?: string | number; accumulated_fees?: string | number } | null>>("get_objects", [[asset.dynamic_asset_data_id]])
      : Promise.resolve([]),
  ])

  const dates = new Set<string>([...issued.keys(), ...reserved.keys(), ...claimed.keys()])
  // Fill calendar days
  for (let t = start.getTime(); t <= end.getTime(); t += 86400_000) {
    dates.add(new Date(t).toISOString().slice(0, 10))
  }
  const points = [...dates].sort().map((date) => ({
    date,
    issued: toFloat(issued.get(date) ?? 0, asset.precision),
    reserved: toFloat(reserved.get(date) ?? 0, asset.precision),
    feesClaimed: toFloat(claimed.get(date) ?? 0, asset.precision),
  }))
  const dynamic = dyn?.[0]
  return {
    assetId: asset.id,
    symbol: asset.symbol,
    precision: asset.precision,
    points,
    currentSupply: toFloat(dynamic?.current_supply ?? 0, asset.precision),
    feePool: toFloat(dynamic?.fee_pool ?? 0, 5),
    accumulatedFees: toFloat(dynamic?.accumulated_fees ?? 0, asset.precision),
    note: "Daily series from Elasticsearch (fee-payer docs only). Long-run snapshots are not stored; older months depend on the public index retention.",
  }
}

async function resolveOne(idOrSymbol: string) {
  await resolveAssets([idOrSymbol])
  const asset = peekAsset(idOrSymbol)
  if (!asset?.id) throw new Error(`Unknown asset ${idOrSymbol}`)
  return asset
}

function emptySeries(asset: { id: string; symbol: string; precision: number }, note: string): IssuerIncomeSeries {
  return {
    assetId: asset.id,
    symbol: asset.symbol,
    precision: asset.precision,
    points: [],
    currentSupply: 0,
    feePool: 0,
    accumulatedFees: 0,
    note,
  }
}

async function dailyAmount(
  index: string,
  start: Date,
  end: Date,
  type: number,
  assetField: string,
  amountField: string,
  assetId: string,
): Promise<Map<string, number>> {
  const data = await esSearch<unknown>(index, {
    size: 0,
    query: {
      bool: {
        filter: [
          { term: { operation_type: type } },
          { term: { [assetField]: assetId } },
          { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } },
          PAYER,
        ],
      },
    },
    aggs: {
      day: {
        date_histogram: { field: "block_data.block_time", calendar_interval: "1d", time_zone: "UTC", min_doc_count: 0 },
        aggs: { amt: { sum: { field: amountField } } },
      },
    },
  }).catch(() => null)
  const out = new Map<string, number>()
  const buckets = (data?.aggregations as { day?: { buckets?: Array<{ key_as_string?: string; amt?: { value?: number } }> } } | undefined)?.day?.buckets ?? []
  for (const bucket of buckets) {
    const date = (bucket.key_as_string ?? "").slice(0, 10)
    if (!date) continue
    out.set(date, bucket.amt?.value ?? 0)
  }
  return out
}

/** Network-wide daily unique issue / reserve / claim_fees counts for charts. */
export async function fetchIssuerOpCounts(days = 90): Promise<Array<{ date: string; issue: number; reserve: number; claim: number }>> {
  if (!networkHasEs()) return []
  const end = new Date()
  const start = new Date(end.getTime() - days * 86400_000)
  const data = await esSearch<unknown>(monthIndexes(start, end), {
    size: 0,
    query: {
      bool: {
        filter: [
          { terms: { operation_type: [14, 15, 43] } },
          { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } },
        ],
      },
    },
    aggs: {
      day: {
        date_histogram: { field: "block_data.block_time", calendar_interval: "1d", time_zone: "UTC" },
        aggs: {
          types: {
            terms: { field: "operation_type", size: 5 },
            aggs: { ops: { cardinality: { field: "operation_id_num", precision_threshold: 40000 } } },
          },
        },
      },
    },
  })
  const buckets = (data.aggregations as { day?: { buckets?: Array<{ key_as_string?: string; types?: { buckets?: Array<{ key: number; ops?: { value?: number } }> } }> } } | undefined)?.day?.buckets ?? []
  return buckets.map((bucket) => {
    const byType = new Map((bucket.types?.buckets ?? []).map((row) => [Number(row.key), row.ops?.value ?? 0]))
    return {
      date: (bucket.key_as_string ?? "").slice(0, 10),
      issue: byType.get(14) ?? 0,
      reserve: byType.get(15) ?? 0,
      claim: byType.get(43) ?? 0,
    }
  }).filter((row) => row.date)
}

export { formatRaw, allOpIndexes }
