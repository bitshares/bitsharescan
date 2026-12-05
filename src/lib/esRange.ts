import { currentNetwork } from "./network.ts"
import { monthIndexes, opIndexPrefix } from "./es.ts"

export type RangeId = "1m" | "6m" | "1y" | "all"

export const RANGE_IDS: RangeId[] = ["1m", "6m", "1y", "all"]

export function lastFullUtcDay() {
  const end = new Date()
  const today = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate())
  return { today, lastFull: new Date(today - 1000) }
}

export function rangeWindow(range: RangeId) {
  const { today, lastFull } = lastFullUtcDay()
  if (range === "all") {
    return {
      start: new Date(currentNetwork() === "testnet" ? "2016-01-01T00:00:00Z" : "2015-10-13T00:00:00Z"),
      end: lastFull,
      index: `${opIndexPrefix()}-*`,
      interval: "month" as const,
    }
  }
  const days = range === "1m" ? 30 : range === "6m" ? 182 : 365
  const start = new Date(today - days * 86400000)
  return { start, end: lastFull, index: monthIndexes(start, lastFull), interval: "day" as const }
}

export function yearBounds(year: number, windowStart: Date, windowEnd: Date) {
  const start = new Date(Date.UTC(year, 0, 1))
  const end = new Date(Date.UTC(year, 11, 31, 23, 59, 59))
  return {
    start: start < windowStart ? windowStart : start,
    end: end > windowEnd ? windowEnd : end,
  }
}
