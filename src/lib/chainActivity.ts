/** Daily BitShares mainnet chain activity, from the static snapshot public/data/chain-activity.json
 * (built by scripts/chain-activity.py from the public operation index). */

export type ActivityDay = { date: string; ops: number; txs: number; active: number; newAccounts: number }
export type ActivityBucket = ActivityDay & { days: number }
export type ActivitySnapshot = { generatedAt: string | null; first: string | null; last: string | null; days: ActivityDay[] }
export type Aggregation = "day" | "week" | "month"
export type ActivityRange = "1m" | "6m" | "1y" | "all"

export const ACTIVITY_RANGES: ActivityRange[] = ["1m", "6m", "1y", "all"]
export const AGGREGATIONS: Aggregation[] = ["day", "week", "month"]

type RawSnapshot = { generated_at?: string; first?: string; last?: string; fields?: string[]; points?: unknown[][] }

let cache: Promise<ActivitySnapshot> | null = null

export function loadChainActivity(): Promise<ActivitySnapshot> {
  if (!cache) {
    cache = (async () => {
      const response = await fetch(`${import.meta.env.BASE_URL}data/chain-activity.json`)
      if (!response.ok) throw new Error(`chain-activity.json HTTP ${response.status}`)
      const body = (await response.json()) as RawSnapshot
      const fields = body.fields ?? ["date", "ops", "txs", "active", "newAccounts"]
      const at = (name: string) => fields.indexOf(name)
      const [iDate, iOps, iTxs, iActive, iNew] = [at("date"), at("ops"), at("txs"), at("active"), at("newAccounts")]
      const days = (body.points ?? [])
        .map((row) => ({
          date: String(row[iDate] ?? ""),
          ops: Number(row[iOps]) || 0,
          txs: Number(row[iTxs]) || 0,
          active: Number(row[iActive]) || 0,
          newAccounts: Number(row[iNew]) || 0,
        }))
        .filter((row) => row.date.length === 10)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      return { generatedAt: body.generated_at ?? null, first: body.first ?? null, last: body.last ?? null, days }
    })()
    cache.catch(() => {
      cache = null
    })
  }
  return cache
}

const DAY_MS = 86_400_000

function utcDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`)
}

/** Days within the range, counted back from the last day in the snapshot. */
export function sliceRange(days: ActivityDay[], range: ActivityRange): ActivityDay[] {
  if (range === "all" || !days.length) return days
  const last = utcDate(days[days.length - 1]!.date)
  const start = new Date(last)
  if (range === "1m") start.setUTCMonth(start.getUTCMonth() - 1)
  else if (range === "6m") start.setUTCMonth(start.getUTCMonth() - 6)
  else start.setUTCFullYear(start.getUTCFullYear() - 1)
  const from = new Date(start.getTime() + DAY_MS).toISOString().slice(0, 10)
  return days.filter((day) => day.date >= from)
}

function bucketKey(iso: string, by: Aggregation) {
  if (by === "month") return `${iso.slice(0, 7)}-01`
  const date = utcDate(iso)
  const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY_MS)
  return monday.toISOString().slice(0, 10)
}

/** Sum operations, transactions and new accounts per week (from Monday) or month; active accounts become the average per day. */
export function aggregate(days: ActivityDay[], by: Aggregation): ActivityBucket[] {
  if (by === "day") return days.map((day) => ({ ...day, days: 1 }))
  const map = new Map<string, ActivityBucket>()
  for (const day of days) {
    const key = bucketKey(day.date, by)
    const row = map.get(key) ?? { date: key, ops: 0, txs: 0, active: 0, newAccounts: 0, days: 0 }
    row.ops += day.ops
    row.txs += day.txs
    row.active += day.active
    row.newAccounts += day.newAccounts
    row.days += 1
    map.set(key, row)
  }
  return [...map.values()].map((row) => ({ ...row, active: Math.round(row.active / Math.max(1, row.days)) }))
}
