import { accountLabel, resolveAccounts } from "./directory.ts"
import { IndexUnavailable, esSearch, esTotal, objectIndex, yearOpIndexes } from "./es.ts"
import { rangeWindow, yearBounds, type RangeId } from "./esRange.ts"
import { currentNetwork, networkHasEs } from "./network.ts"

const LIFETIME_SINCE = "2100-01-01T00:00:00"
const CARD = { precision_threshold: 40000 }

export type ReferralRow = {
  id: string
  name: string
  accounts: number
  lifetimeMembers: number
}

export type UpgradePoint = { date: string; value: number; cumulative: number }

export type ReferralsOverview = {
  totalAccounts: number
  lifetimeMembers: number
  referrers: ReferralRow[]
  registrars: ReferralRow[]
  lifetimeReferrers: ReferralRow[]
  upgrades: UpgradePoint[]
  upgradeTotal: number
  bucket: "day" | "month"
}

type TermsBucket = {
  key?: string
  doc_count?: number
  ltm?: { doc_count?: number }
}

function named(rows: ReferralRow[]): ReferralRow[] {
  return rows.map((row) => ({ ...row, name: accountLabel(row.id) }))
}

function fromBuckets(buckets: TermsBucket[] | undefined): ReferralRow[] {
  return (buckets ?? [])
    .map((bucket) => ({
      id: String(bucket.key ?? ""),
      name: String(bucket.key ?? ""),
      accounts: bucket.doc_count ?? 0,
      lifetimeMembers: bucket.ltm?.doc_count ?? 0,
    }))
    .filter((row) => row.id)
}

async function termLeaders(field: string, size: number): Promise<ReferralRow[]> {
  const data = await esSearch<unknown>(objectIndex("account"), {
    size: 0,
    track_total_hits: false,
    aggs: {
      rows: {
        terms: { field, size },
        aggs: { ltm: { filter: { range: { membership_expiration_date: { gte: LIFETIME_SINCE } } } } },
      },
    },
  })
  return fromBuckets((data.aggregations as { rows?: { buckets?: TermsBucket[] } } | undefined)?.rows?.buckets)
}

async function upgradeHistogram(range: RangeId): Promise<{ points: UpgradePoint[]; total: number; bucket: "day" | "month" }> {
  const window = rangeWindow(range)
  const filters = [
    { term: { operation_type: 8 } },
    { term: { "operation_history.op_object.upgrade_to_lifetime_member": true } },
  ]
  const buckets = range === "all"
    ? await upgradesByYear(window.start, window.end, window.interval, filters)
    : await oneUpgradeHistogram(window.index, window.start, window.end, window.interval, filters)
  let cumulative = 0
  const points: UpgradePoint[] = []
  for (const bucket of buckets) {
    const date = (bucket.key_as_string ?? "").slice(0, 10)
    if (!date) continue
    const value = Math.round(bucket.ops?.value ?? bucket.doc_count ?? 0)
    cumulative += value
    points.push({ date, value, cumulative })
  }
  const first = points.findIndex((point) => point.value > 0)
  const trimmed = range === "all" && first > 0 ? points.slice(first) : points
  return { points: trimmed, total: cumulative, bucket: window.interval }
}

type DayBucket = { key_as_string?: string; doc_count?: number; ops?: { value?: number } }

async function oneUpgradeHistogram(
  index: string,
  start: Date,
  end: Date,
  interval: "day" | "month",
  filters: unknown[],
): Promise<DayBucket[]> {
  const data = await esSearch<unknown>(index, {
    size: 0,
    query: {
      bool: {
        filter: [
          { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } },
          ...filters,
        ],
      },
    },
    aggs: {
      per_day: {
        date_histogram: {
          field: "block_data.block_time",
          calendar_interval: interval,
          min_doc_count: 0,
          extended_bounds: { min: start.toISOString(), max: end.toISOString() },
        },
        aggs: { ops: { cardinality: { field: "operation_id_num", ...CARD } } },
      },
    },
  })
  return ((data.aggregations as { per_day?: { buckets?: DayBucket[] } } | undefined)?.per_day?.buckets ?? []) as DayBucket[]
}

async function upgradesByYear(
  start: Date,
  end: Date,
  interval: "day" | "month",
  filters: unknown[],
): Promise<DayBucket[]> {
  const firstYear = currentNetwork() === "testnet" ? 2016 : 2015
  const years: number[] = []
  for (let year = firstYear; year <= end.getUTCFullYear(); year += 1) years.push(year)
  const out: DayBucket[] = []
  for (const year of years) {
    const bounds = yearBounds(year, start, end)
    try {
      out.push(...await oneUpgradeHistogram(yearOpIndexes(year), bounds.start, bounds.end, interval, filters))
    } catch (error) {
      const message = error instanceof Error ? error.message : ""
      if (/index_not_found|no such index/i.test(message)) continue
      throw error
    }
  }
  return out.filter((bucket) => bucket.key_as_string)
}

export async function fetchReferralsOverview(size = 50, upgradeRange: RangeId = "all"): Promise<ReferralsOverview> {
  if (!networkHasEs()) throw new IndexUnavailable()
  const top = Math.min(Math.max(size, 10), 100)
  const [total, lifetime, referrers, registrars, lifetimeReferrers, upgrades] = await Promise.all([
    esSearch(objectIndex("account"), { size: 0, track_total_hits: true, query: { match_all: {} } }),
    esSearch(objectIndex("account"), {
      size: 0,
      track_total_hits: true,
      query: { range: { membership_expiration_date: { gte: LIFETIME_SINCE } } },
    }),
    termLeaders("referrer.keyword", top),
    termLeaders("registrar.keyword", top),
    termLeaders("lifetime_referrer.keyword", top),
    upgradeHistogram(upgradeRange),
  ])
  const ids = [...referrers, ...registrars, ...lifetimeReferrers].map((row) => row.id)
  await resolveAccounts(ids)
  return {
    totalAccounts: esTotal(total).value,
    lifetimeMembers: esTotal(lifetime).value,
    referrers: named(referrers),
    registrars: named(registrars),
    lifetimeReferrers: named(lifetimeReferrers),
    upgrades: upgrades.points,
    upgradeTotal: upgrades.total,
    bucket: upgrades.bucket,
  }
}
