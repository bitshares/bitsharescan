import { getNode } from "./node.ts"
import { peekAsset, resolveAssets } from "./directory.ts"
import { toFloat } from "./format.ts"

export type DepthLevel = {
  /** Market price in base-per-quote (same units as get_order_book / ticker). */
  price: number
  /** Amount of the sold asset at this group, in display units. */
  forSale: number
  /** Sold asset id (base of the grouped call). */
  soldId: string
}

export type DepthBook = {
  /** Orders selling `base` for `quote` (= bids on the base/quote market). */
  bids: DepthLevel[]
  /** Orders selling `quote` for `base` (= asks on the base/quote market). */
  asks: DepthLevel[]
  group: number
}

type RawPrice = {
  base: { amount: string | number; asset_id: string }
  quote: { amount: string | number; asset_id: string }
}

type RawGroup = {
  min_price: RawPrice
  max_price: RawPrice
  total_for_sale: string | number
}

/**
 * BitShares orders API groups prices by truncating to `group` (powers of ten work: 10, 100).
 * Coarser groups draw a smoother depth curve; finer ones show walls.
 */
export const DEPTH_GROUPS = [10, 100] as const
export type DepthGroup = (typeof DEPTH_GROUPS)[number]

function marketPrice(price: RawPrice, marketBaseId: string, marketQuoteId: string): number {
  const baseAsset = peekAsset(price.base.asset_id)
  const quoteAsset = peekAsset(price.quote.asset_id)
  const sold = toFloat(price.base.amount, baseAsset?.precision ?? 0)
  const recv = toFloat(price.quote.amount, quoteAsset?.precision ?? 0)
  if (!(sold > 0) || !(recv > 0)) return Number.NaN
  // price.base is the asset being sold; market price is always base/quote (BTS per USDT etc.).
  if (price.base.asset_id === marketBaseId && price.quote.asset_id === marketQuoteId) return sold / recv
  if (price.base.asset_id === marketQuoteId && price.quote.asset_id === marketBaseId) return recv / sold
  return Number.NaN
}

function normalize(groups: RawGroup[], marketBaseId: string, marketQuoteId: string, soldId: string): DepthLevel[] {
  const soldPrec = peekAsset(soldId)?.precision ?? 0
  const rows: DepthLevel[] = []
  for (const group of groups ?? []) {
    const forSale = toFloat(group.total_for_sale, soldPrec)
    if (!(forSale > 0)) continue
    const price = marketPrice(group.min_price, marketBaseId, marketQuoteId)
    if (!(price > 0) || !Number.isFinite(price)) continue
    rows.push({ price, forSale, soldId })
  }
  return rows
}

/**
 * Cumulative depth for `base`/`quote` (symbols or ids), via orders_api get_grouped_limit_orders.
 * Returns null when the node has no orders API.
 */
export async function fetchDepth(base: string, quote: string, group: DepthGroup = 100, limit = 80): Promise<DepthBook | null> {
  await resolveAssets([base, quote])
  const baseAsset = peekAsset(base)
  const quoteAsset = peekAsset(quote)
  if (!baseAsset?.id || !quoteAsset?.id) return null
  let rawBids: RawGroup[]
  let rawAsks: RawGroup[]
  try {
    ;[rawBids, rawAsks] = await Promise.all([
      getNode().pluginCall("orders", "get_grouped_limit_orders", [baseAsset.id, quoteAsset.id, group, null, limit]) as Promise<RawGroup[]>,
      getNode().pluginCall("orders", "get_grouped_limit_orders", [quoteAsset.id, baseAsset.id, group, null, limit]) as Promise<RawGroup[]>,
    ])
  } catch {
    return null
  }
  if (!Array.isArray(rawBids) || !Array.isArray(rawAsks)) return null
  const bids = normalize(rawBids, baseAsset.id, quoteAsset.id, baseAsset.id).sort((a, b) => b.price - a.price)
  const asks = normalize(rawAsks, baseAsset.id, quoteAsset.id, quoteAsset.id).sort((a, b) => a.price - b.price)
  return { bids, asks, group }
}

export type DepthPoint = { price: number; cumulative: number }

/**
 * Build cumulative curves in `amountAssetId` units (the order-book "Amount" column asset).
 * Bids accumulate from the best bid down; asks from the best ask up.
 */
export function cumulativeDepth(
  book: DepthBook,
  amountAssetId: string,
  marketBaseId: string,
): { bids: DepthPoint[]; asks: DepthPoint[]; mid: number | null } {
  const toAmount = (level: DepthLevel): number => {
    if (level.soldId === amountAssetId) return level.forSale
    // Convert via market price (base per quote).
    if (amountAssetId === marketBaseId) {
      // need base units; selling quote → base = forSale_quote * price
      return level.forSale * level.price
    }
    // need quote units; selling base → quote = forSale_base / price
    return level.price > 0 ? level.forSale / level.price : 0
  }

  let run = 0
  const bids: DepthPoint[] = []
  for (const level of book.bids) {
    const amt = toAmount(level)
    if (!(amt > 0)) continue
    run += amt
    bids.push({ price: level.price, cumulative: run })
  }

  run = 0
  const asks: DepthPoint[] = []
  for (const level of book.asks) {
    const amt = toAmount(level)
    if (!(amt > 0)) continue
    run += amt
    asks.push({ price: level.price, cumulative: run })
  }

  const bestBid = book.bids[0]?.price
  const bestAsk = book.asks[0]?.price
  const mid =
    bestBid != null && bestAsk != null && bestBid > 0 && bestAsk > 0
      ? (bestBid + bestAsk) / 2
      : bestBid ?? bestAsk ?? null

  return { bids, asks, mid }
}
