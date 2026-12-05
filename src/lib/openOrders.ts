import { peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import { esSearch, objectIndex, type EsHit } from "./es.ts"

/**
 * The whole open order book as mirrored in Elasticsearch (`objects-limitorder`, one document per live order).
 * The node has no "all orders" call, so everything here is aggregated server-side in ES.
 *
 * Fields: `sell_price.base` is the asset being sold (the order's full price base), `for_sale` the amount still unfilled,
 * `sell_price.quote` what is wanted for the price's base. The unfilled order therefore receives
 * `for_sale * quote.amount / base.amount` of the quote asset.
 */

const CORE = "1.3.0"
const BASE_ID = "sell_price.base.asset_id.keyword"
const QUOTE_ID = "sell_price.quote.asset_id.keyword"
const SELLER = "seller.keyword"

/** The index keeps a few rows for orders that have long since expired on chain (missed deletes). They are not live. */
const LIVE = { range: { expiration: { gte: "now" } } }

/** Only trust a BTS price taken from the book when the best bid and ask agree within this factor. */
const MAX_SPREAD = 3

/** ...and when at least this many different accounts quote it against BTS on one side. */
const MIN_QUOTERS = 2

export const EXPIRY_WINDOWS = ["1h", "24h", "7d"] as const
export type ExpiryWindow = (typeof EXPIRY_WINDOWS)[number]

export type OrderRow = {
  id: string
  seller: string
  sellAsset: string
  receiveAsset: string
  /** Unfilled amount, raw units of `sellAsset`. */
  forSale: number
  /** What the unfilled part receives, raw units of `receiveAsset`. */
  receive: number
  expiration: string
  /** BTS-equivalent of the unfilled amount, whole BTS. Null when the sold asset has no BTS price. */
  bts: number | null
}

export type MarketRow = {
  /** The two assets, sorted so the same pair always has the same key. */
  a: string
  b: string
  orders: number
  ordersA: number
  ordersB: number
  /** Unfilled raw amount sold of each asset. */
  forSaleA: number
  forSaleB: number
  /** BTS-equivalent of both sides, whole BTS. Null if neither side can be priced. */
  bts: number | null
  /** True when only one side could be priced, so `bts` is a lower bound. */
  partial: boolean
}

export type MakerRow = {
  id: string
  orders: number
  assets: number
  bts: number
  unpriced: number
  topAsset: string
}

export type OrderBookOverview = {
  total: number
  sellers: number
  markets: number
  /** Block time of the newest row (UTC ISO, no zone). */
  newest: string
  /** Rows in the index whose expiration has already passed; excluded everywhere. */
  stale: number
  expiring: Record<ExpiryWindow, number>
  /** BTS escrowed by orders that sell BTS: the exact unfilled amounts, whole BTS. */
  btsLocked: number
  btsLockedOrders: number
  /** Estimated BTS-equivalent of everything that could be priced, whole BTS. */
  btsTotal: number
  pricedOrders: number
  pricedAssets: number
  marketRows: MarketRow[]
  makers: MakerRow[]
  /** BTS (raw units) per raw unit of each priced asset. */
  prices: Map<string, number>
  corePrecision: number
}

type Bucket<T = Record<string, never>> = T & { key: string | string[]; key_as_string?: string; doc_count: number }
type SumAgg = { value?: number }
type PriceBucket = Bucket<{ px?: SumAgg; who?: SumAgg }>
type PairBucket = Bucket<{ sold?: SumAgg }>
type SellerBucket = Bucket<{ assets?: { buckets?: Array<Bucket<{ sold?: SumAgg }>> } }>

type OrderSource = {
  id: string
  seller: string
  expiration: string
  for_sale: number | string
  sell_price: { base: { amount: number | string; asset_id: string }; quote: { amount: number | string; asset_id: string } }
}

const RATIO = "doc['sell_price.base.amount'].value / (double) doc['sell_price.quote.amount'].value"

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

type Agg = {
  value?: number
  buckets?: unknown[]
  value_as_string?: string
  doc_count?: number
  sold?: { value?: number }
  rows?: { buckets?: unknown[] }
  bid?: { rows?: { buckets?: unknown[] } }
  ask?: { rows?: { buckets?: unknown[] } }
}

function aggs(data: { aggregations?: unknown }): Record<string, Agg | undefined> {
  return (data.aggregations ?? {}) as Record<string, Agg | undefined>
}

function windowFilter(window: ExpiryWindow) {
  return { range: { expiration: { gte: "now", lte: `now+${window}` } } }
}

/** Best bid and best ask against BTS from the book itself, turned into BTS per raw unit of each asset. */
function priceMap(buckets: { bid: PriceBucket[]; ask: PriceBucket[] }): Map<string, number> {
  const out = new Map<string, number>([[CORE, 1]])
  const bids = new Map<string, number>()
  const asks = new Map<string, number>()
  const who = new Map<string, number>()
  // Selling BTS for X at base/quote BTS per X: the highest such price is the best bid for X.
  for (const row of buckets.bid) {
    bids.set(String(row.key), num(row.px?.value))
    who.set(String(row.key), num(row.who?.value))
  }
  // Selling X for BTS at quote/base BTS per X: the lowest such price is the best ask.
  for (const row of buckets.ask) {
    asks.set(String(row.key), num(row.px?.value))
    who.set(String(row.key), Math.max(who.get(String(row.key)) ?? 0, num(row.who?.value)))
  }
  for (const id of new Set([...bids.keys(), ...asks.keys()])) {
    if (id === CORE) continue
    const bid = bids.get(id) ?? 0
    const ask = asks.get(id) ?? 0
    // One-sided books are not priced: a lone far-off order would otherwise value spam assets in the billions.
    if (!(bid > 0) || !(ask > 0)) continue
    // A book quoted by a single account (often the asset's own issuer) is not a market price.
    if ((who.get(id) ?? 0) < MIN_QUOTERS) continue
    const hi = Math.max(bid, ask)
    const lo = Math.min(bid, ask)
    if (hi / lo > MAX_SPREAD) continue
    out.set(id, Math.sqrt(bid * ask))
  }
  return out
}

function valueSort(prices: Map<string, number>) {
  const p: Record<string, number> = {}
  for (const [id, ratio] of prices) p[id] = ratio
  return [
    {
      _script: {
        type: "number",
        order: "desc",
        script: {
          lang: "painless",
          source: "params.p.getOrDefault(doc['sell_price.base.asset_id.keyword'].value, 0.0) * doc['for_sale'].value",
          params: { p },
        },
      },
    },
  ]
}

function toRow(hit: EsHit<OrderSource>, prices: Map<string, number>, corePrecision: number): OrderRow | null {
  const src = hit._source
  if (!src) return null
  const forSale = num(src.for_sale)
  const base = num(src.sell_price.base.amount)
  const quote = num(src.sell_price.quote.amount)
  const ratio = prices.get(src.sell_price.base.asset_id)
  return {
    id: src.id,
    seller: src.seller,
    sellAsset: src.sell_price.base.asset_id,
    receiveAsset: src.sell_price.quote.asset_id,
    forSale,
    receive: base > 0 ? (forSale * quote) / base : 0,
    expiration: src.expiration,
    bts: ratio == null ? null : (forSale * ratio) / 10 ** corePrecision,
  }
}

async function finishRows(rows: OrderRow[]): Promise<OrderRow[]> {
  await Promise.all([
    resolveAccounts(rows.map((row) => row.seller)),
    resolveAssets(rows.flatMap((row) => [row.sellAsset, row.receiveAsset])),
  ])
  return rows
}

export async function fetchOrderBookOverview(): Promise<OrderBookOverview> {
  const index = objectIndex("limitorder")
  const [summary, price, pairs, sellerData] = await Promise.all([
    esSearch<unknown>(index, {
      size: 0,
      track_total_hits: true,
      query: LIVE,
      aggs: {
        sellers: { cardinality: { field: SELLER, precision_threshold: 3000 } },
        newest: { max: { field: "block_time" } },
        e1h: { filter: windowFilter("1h") },
        e24h: { filter: windowFilter("24h") },
        e7d: { filter: windowFilter("7d") },
        expired: { global: {}, aggs: { rows: { filter: { range: { expiration: { lt: "now" } } } } } },
        locked: { filter: { term: { [BASE_ID]: CORE } }, aggs: { sold: { sum: { field: "for_sale" } } } },
      },
    }),
    esSearch<unknown>(index, {
      size: 0,
      track_total_hits: false,
      query: LIVE,
      aggs: {
        bid: {
          filter: { term: { [BASE_ID]: CORE } },
          aggs: {
            rows: {
              terms: { field: QUOTE_ID, size: 5000 },
              aggs: { px: { max: { script: { source: RATIO } } }, who: { cardinality: { field: SELLER } } },
            },
          },
        },
        ask: {
          filter: { term: { [QUOTE_ID]: CORE } },
          aggs: {
            rows: {
              terms: { field: BASE_ID, size: 5000 },
              aggs: {
                px: { min: { script: { source: "doc['sell_price.quote.amount'].value / (double) doc['sell_price.base.amount'].value" } } },
                who: { cardinality: { field: SELLER } },
              },
            },
          },
        },
      },
    }),
    esSearch<unknown>(index, {
      size: 0,
      track_total_hits: false,
      query: LIVE,
      aggs: {
        rows: {
          multi_terms: { terms: [{ field: BASE_ID }, { field: QUOTE_ID }], size: 20000 },
          aggs: { sold: { sum: { field: "for_sale" } } },
        },
      },
    }),
    esSearch<unknown>(index, {
      size: 0,
      track_total_hits: false,
      query: LIVE,
      aggs: {
        rows: {
          terms: { field: SELLER, size: 2000 },
          aggs: { assets: { terms: { field: BASE_ID, size: 200 }, aggs: { sold: { sum: { field: "for_sale" } } } } },
        },
      },
    }),
  ])

  const sum = aggs(summary)
  const total = num((summary.hits?.total as { value?: number } | undefined)?.value)
  const prices = priceMap({
    bid: (aggs(price).bid?.rows?.buckets ?? []) as PriceBucket[],
    ask: (aggs(price).ask?.rows?.buckets ?? []) as PriceBucket[],
  })
  await resolveAssets([CORE])
  const corePrecision = peekAsset(CORE)?.precision ?? 5
  const toBts = (assetId: string, raw: number): number | null => {
    const ratio = prices.get(assetId)
    return ratio == null ? null : (raw * ratio) / 10 ** corePrecision
  }

  // Directional rows (selling A for B) -> one row per unordered market.
  const marketMap = new Map<string, MarketRow>()
  for (const row of (aggs(pairs).rows?.buckets ?? []) as PairBucket[]) {
    const [sell, want] = row.key as string[]
    if (!sell || !want) continue
    const [a, b] = sortPair(sell, want)
    const key = `${a}|${b}`
    const entry = marketMap.get(key) ?? { a, b, orders: 0, ordersA: 0, ordersB: 0, forSaleA: 0, forSaleB: 0, bts: null, partial: false }
    const sold = num(row.sold?.value)
    entry.orders += row.doc_count
    if (sell === a) {
      entry.ordersA += row.doc_count
      entry.forSaleA += sold
    } else {
      entry.ordersB += row.doc_count
      entry.forSaleB += sold
    }
    marketMap.set(key, entry)
  }
  let btsTotal = 0
  let pricedOrders = 0
  for (const [key, row] of marketMap) {
    const valueA = toBts(row.a, row.forSaleA)
    const valueB = toBts(row.b, row.forSaleB)
    if (valueA != null) { btsTotal += valueA; pricedOrders += row.ordersA }
    if (valueB != null) { btsTotal += valueB; pricedOrders += row.ordersB }
    // A side with no orders contributes nothing and does not make the market partial.
    const missingA = row.ordersA > 0 && valueA == null
    const missingB = row.ordersB > 0 && valueB == null
    const priced = (valueA ?? 0) + (valueB ?? 0)
    marketMap.set(key, {
      ...row,
      bts: valueA == null && valueB == null ? null : priced,
      partial: (missingA || missingB) && !(missingA && missingB),
    })
  }
  const marketRows = [...marketMap.values()]

  const makers: MakerRow[] = []
  for (const row of (aggs(sellerData).rows?.buckets ?? []) as SellerBucket[]) {
    let bts = 0
    let unpriced = 0
    let top = ""
    let topValue = -1
    for (const asset of row.assets?.buckets ?? []) {
      const id = String(asset.key)
      const value = toBts(id, num(asset.sold?.value))
      if (value == null) unpriced += asset.doc_count
      else bts += value
      const rank = value ?? asset.doc_count * 1e-9
      if (rank > topValue) { topValue = rank; top = id }
    }
    makers.push({
      id: String(row.key),
      orders: row.doc_count,
      assets: row.assets?.buckets?.length ?? 0,
      bts,
      unpriced,
      topAsset: top,
    })
  }

  return {
    total,
    sellers: Math.round(num(sum.sellers?.value)),
    markets: marketRows.length,
    newest: String(sum.newest?.value_as_string ?? "").replace(/\.\d+Z$/, "").replace("Z", ""),
    stale: num((sum.expired as { rows?: { doc_count?: number } } | undefined)?.rows?.doc_count),
    expiring: { "1h": num(sum.e1h?.doc_count), "24h": num(sum.e24h?.doc_count), "7d": num(sum.e7d?.doc_count) },
    btsLocked: num(sum.locked?.sold?.value) / 10 ** corePrecision,
    btsLockedOrders: num(sum.locked?.doc_count),
    btsTotal,
    pricedOrders,
    pricedAssets: prices.size - 1,
    marketRows,
    makers,
    prices,
    corePrecision,
  }
}

function sortPair(x: string, y: string): [string, string] {
  const nx = Number(x.split(".")[2])
  const ny = Number(y.split(".")[2])
  return nx <= ny ? [x, y] : [y, x]
}

/** Resolves the names and assets shown in the visible rows of the overview tables. */
export async function resolveOverview(markets: MarketRow[], makers: MakerRow[]): Promise<void> {
  await Promise.all([
    resolveAssets([...markets.flatMap((row) => [row.a, row.b]), ...makers.map((row) => row.topAsset)]),
    resolveAccounts(makers.map((row) => row.id)),
  ])
}

/** Largest orders by BTS-equivalent value over the whole book, optionally only those expiring inside a window. */
export async function fetchLargestOrders(
  overview: OrderBookOverview,
  scope: "all" | "bts",
  expiring: ExpiryWindow | null,
  size = 20,
): Promise<OrderRow[]> {
  // "bts": only orders that sell BTS, ranked by the exact unfilled amount. "all": every priced order, by estimate.
  const filters: unknown[] = [expiring ? windowFilter(expiring) : LIVE]
  if (scope === "bts") filters.push({ term: { [BASE_ID]: CORE } })
  const data = await esSearch<OrderSource>(objectIndex("limitorder"), {
    size,
    track_total_hits: false,
    query: { bool: { filter: filters } },
    sort: scope === "bts" ? [{ for_sale: "desc" }] : valueSort(overview.prices),
    _source: ["id", "seller", "expiration", "for_sale", "sell_price"],
  })
  const rows = (data.hits?.hits ?? [])
    .map((hit) => toRow(hit, overview.prices, overview.corePrecision))
    .filter((row): row is OrderRow => row != null)
  return finishRows(rows)
}

/** Largest resting orders of one market, each side by its own unfilled amount. */
export async function fetchMarketOrders(
  overview: OrderBookOverview,
  a: string,
  b: string,
  size = 15,
): Promise<{ sellA: OrderRow[]; sellB: OrderRow[] }> {
  const side = async (sell: string, want: string) => {
    const data = await esSearch<OrderSource>(objectIndex("limitorder"), {
      size,
      track_total_hits: false,
      query: { bool: { filter: [LIVE, { term: { [BASE_ID]: sell } }, { term: { [QUOTE_ID]: want } }] } },
      sort: [{ for_sale: "desc" }],
      _source: ["id", "seller", "expiration", "for_sale", "sell_price"],
    })
    const rows = (data.hits?.hits ?? [])
      .map((hit) => toRow(hit, overview.prices, overview.corePrecision))
      .filter((row): row is OrderRow => row != null)
    return finishRows(rows)
  }
  const [sellA, sellB] = await Promise.all([side(a, b), side(b, a)])
  return { sellA, sellB }
}
