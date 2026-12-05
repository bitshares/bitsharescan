import { fetchMarketCandles, type CandleBucket } from "./chain.ts"
import { parseChainTime } from "./format.ts"
import { FEED_WINDOWS, fetchFeedHistory, feedWindowRange, type FeedBucket, type FeedWindow } from "./history.ts"

export type DexClose = { time: string; price: number }

export type FeedDexHistory = {
  buckets: FeedBucket[]
  dex: DexClose[]
  total: number
  publishers: number
}

const WINDOW_BUCKET: Record<FeedWindow, CandleBucket> = {
  "1d": 3600,
  "7d": 14400,
  "30d": 86400,
  "1y": 604800,
}

/**
 * DEX closes for one smart asset vs its backing asset, in backing units per 1 asset,
 * matching the feed-history scale. Uses the history plugin's get_market_history.
 */
export async function fetchDexCloses(assetId: string, backingId: string, window: FeedWindow): Promise<DexClose[]> {
  const { start, bucketSec } = feedWindowRange(window)
  const startMs = start.getTime()
  // Request is (backing, asset) so close is backing per 1 asset, like the settlement price.
  const candles = await fetchMarketCandles(backingId, assetId, WINDOW_BUCKET[window])
  return candles.flatMap((row) => {
    const at = parseChainTime(row.time)
    if (!Number.isFinite(at) || at < startMs - bucketSec * 1000) return []
    if (!Number.isFinite(row.close) || row.close <= 0) return []
    return [{ time: row.time.slice(0, 19), price: row.close }]
  })
}

/** Median settlement / CER history plus DEX closes for the same window. */
export async function fetchFeedDexHistory(assetId: string, backingId: string, window: FeedWindow, scale: number): Promise<FeedDexHistory> {
  const [feed, dex] = await Promise.all([
    fetchFeedHistory(assetId, window, scale),
    fetchDexCloses(assetId, backingId, window).catch(() => [] as DexClose[]),
  ])
  return { buckets: feed.buckets, dex, total: feed.total, publishers: feed.publishers }
}

export { FEED_WINDOWS }
export type { FeedWindow }
