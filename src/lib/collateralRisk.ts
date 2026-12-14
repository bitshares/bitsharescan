import { fetchPreparedBitassets } from "./assetRisk.ts"
import type { PreparedBitasset } from "./assetRisk.ts"
import { peekAsset, resolveAccounts } from "./directory.ts"
import { db } from "./node.ts"

/*
 * Collateral risk per smart asset, from live database-API data (get_objects + get_call_orders).
 *
 * The rules follow bitshares-core after the BSIP74 / core-1270 / core-2481 / core-2582 hard forks:
 * - A debt position is margin called when collateral / debt <= current_maintenance_collateralization, which is
 *   ~median_feed.settlement_price * MCR (asset_bitasset_data_object::refresh_cache). So CR is measured against the
 *   median feed, and CR <= MCR means "in margin call". The target collateral ratio only limits how much is sold.
 * - Undercollateralization ("black swan") is checked on the least collateralized position
 *   (database::check_for_blackswan): it triggers when ~collateralization > max_short_squeeze_price, i.e.
 *   collateral / debt > feed * MSSR fails, i.e. CR < MSSR (strict after core-2481). Order-book bids above the
 *   squeeze price can postpone it; this view ignores order-book liquidity.
 * - What happens then depends on the black swan response method (BSRM):
 *   global_settlement (0) settles the whole asset; no_settlement (1) never settles but caps the current feed at the
 *   least collateralized position; individual_settlement_to_fund (2, checked against the median feed) and
 *   individual_settlement_to_order (3) settle only the positions below MSSR.
 * - A feed drop of d means the collateral loses d of its value against the debt asset: every CR becomes CR * (1 - d).
 */

const CALL_LIMIT = 300
const OBJECT_BATCH = 100
const CONCURRENCY = 4
const CACHE_TTL_MS = 60_000
const RATIO_DENOM = 1000n

export const STRESS_DROPS = [0, 5, 10, 20, 30, 50] as const

export type Bsrm = 0 | 1 | 2 | 3

type FeedRaw = { debt: bigint; coll: bigint }

export type CollateralPosition = {
  id: string
  borrower: string
  /** Raw integer amounts. */
  debt: bigint
  collateral: bigint
  /** Collateral ratio against the median feed (1.5 = 150%), null without a feed. */
  ratio: number | null
  /** Target collateral ratio, if the owner set one (only limits how much is sold in a margin call). */
  tcr: number | null
  /** Collateral price at which this position reaches MCR: debt-asset units per 1 collateral unit (human units). */
  callPrice: number | null
  /** Collateral price at which this position drops below MSSR (the undercollateralization line). */
  swanPrice: number | null
  /** Feed drop (0..1) that puts the position at MCR; 0 when it is already margin called. */
  dropToCall: number | null
  /** Feed drop (0..1) that puts the position below MSSR; 0 when it already is. */
  dropToSwan: number | null
}

export type StressRow = {
  drop: number
  calledCount: number
  calledDebt: bigint
  calledCollateral: bigint
  underCount: number
  underDebt: bigint
  underCollateral: bigint
  /** Aggregate collateral / aggregate debt after the drop, against the median feed. */
  aggregateRatio: number | null
}

export type Bucket = {
  key: string
  /** Lower and upper bound as multiples; null for open ends. */
  lo: number | null
  hi: number | null
  kind: "under" | "call" | "ok"
  count: number
  debt: bigint
  collateral: bigint
}

export type CollateralAsset = {
  assetId: string
  symbol: string
  precision: number
  backingId: string
  backingSymbol: string
  backingPrecision: number
  bsrm: Bsrm
  globallySettled: boolean
  individualDebt: bigint
  individualFund: bigint
  settlementFund: bigint
  /** Median feed: debt-asset raw units per collateral raw units; null without a feed. */
  feed: FeedRaw | null
  /** Current feed, which differs from the median when BSRM 1 or 2 caps it. */
  currentFeed: FeedRaw | null
  feedPublished: string | null
  /** Human units: collateral per 1 debt unit, and debt units per 1 collateral unit. */
  feedCollPerDebt: number | null
  feedDebtPerColl: number | null
  currentDebtPerColl: number | null
  mcrRaw: number | null
  mssrRaw: number | null
  icrRaw: number | null
  mcfrRaw: number | null
  positions: CollateralPosition[]
  truncated: boolean
  totalDebt: bigint
  totalCollateral: bigint
  aggregateRatio: number | null
  minRatio: number | null
  calledNow: number
  underNow: number
  /** Feed drop (0..1) at which the least collateralized position falls below MSSR. */
  swanDrop: number | null
  /** Feed drop (0..1) at which the first position reaches MCR. */
  firstCallDrop: number | null
  /** Feed drop (0..1) at which aggregate collateral no longer covers aggregate debt at the feed (CR 100%). */
  insolventDrop: number | null
  /** Approximate collateral value in BTS for ranking; null when the backing cannot be valued. */
  collateralBts: number | null
}

export type CollateralOverview = {
  assets: CollateralAsset[]
  /** Every non-prediction-market smart asset (for status lookups of assets without positions). */
  all: PreparedBitasset[]
  bitassets: number
  failedSymbols: string[]
  /** Default asset: the asset with a live feed and the most positions, then the most collateral. */
  defaultSymbol: string | null
}

let cache: { at: number; value: Promise<CollateralOverview> } | null = null

export function fetchCollateralOverview(): Promise<CollateralOverview> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value
  const value = loadOverview().catch((error: unknown) => {
    if (cache?.value === value) cache = null
    throw error
  })
  cache = { at: Date.now(), value }
  return value
}

async function loadOverview(): Promise<CollateralOverview> {
  const prepared = (await fetchPreparedBitassets()).filter((item) => !item.bitasset.is_prediction_market)
  const supply = await loadSupplies(prepared)
  const candidates = prepared.filter((item) => !item.globally && (supply.get(item.asset.dynamic_asset_data_id ?? "") ?? 0n) > 0n)
  const failedSymbols: string[] = []
  const loaded = await mapPool(candidates, CONCURRENCY, async (item) => {
    try {
      const calls = (await db<Array<Record<string, unknown>>>("get_call_orders", [item.asset.id, CALL_LIMIT])) ?? []
      return { item, calls }
    } catch {
      failedSymbols.push(item.asset.symbol)
      return { item, calls: [] as Array<Record<string, unknown>> }
    }
  })
  const assets = loaded.filter((entry) => entry.calls.length).map((entry) => buildAsset(entry.item, entry.calls))
  // BTS value of each backing: BTS itself, or a smart asset backed by BTS (valued at its median feed).
  const byId = new Map(prepared.map((item) => [item.asset.id, item]))
  for (const asset of assets) asset.collateralBts = collateralInBts(asset, byId)
  await resolveAccounts(assets.flatMap((asset) => asset.positions.slice(0, 50).map((row) => row.borrower)))
  const ranked = [...assets].filter((asset) => asset.feed).sort((a, b) =>
    b.positions.length - a.positions.length || (b.collateralBts ?? -1) - (a.collateralBts ?? -1))
  return {
    assets,
    all: prepared,
    bitassets: prepared.length,
    failedSymbols: [...new Set(failedSymbols)],
    defaultSymbol: ranked[0]?.symbol ?? assets[0]?.symbol ?? null,
  }
}

async function loadSupplies(items: PreparedBitasset[]): Promise<Map<string, bigint>> {
  const ids = items.map((item) => item.asset.dynamic_asset_data_id).filter((id): id is string => !!id)
  const out = new Map<string, bigint>()
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += OBJECT_BATCH) chunks.push(ids.slice(i, i + OBJECT_BATCH))
  const results = await Promise.all(chunks.map((chunk) =>
    db<Array<{ id?: string; current_supply?: string | number } | null>>("get_objects", [chunk]).catch(() => null)))
  results.forEach((rows, index) => {
    if (!rows) {
      // Unknown supply: keep the assets so their call orders are still checked.
      for (const id of chunks[index] ?? []) out.set(id, 1n)
      return
    }
    for (const row of rows) if (row?.id) out.set(row.id, big(row.current_supply))
  })
  return out
}

type FeedLike = { settlement_price?: RawPrice; maintenance_collateral_ratio?: number; maximum_short_squeeze_ratio?: number; initial_collateral_ratio?: number }

/** Builds the per-asset model from a bitasset and its raw call orders. */
export function buildAsset(item: PreparedBitasset, calls: Array<Record<string, unknown>>): CollateralAsset {
  const bit = item.bitasset
  const median = bit.median_feed as FeedLike | undefined
  const current = bit.current_feed as FeedLike | undefined
  const backingId = bit.options?.short_backing_asset ?? "1.3.0"
  const backing = peekAsset(backingId)
  const precision = item.asset.precision
  const backingPrecision = backing?.precision ?? 5
  const feed = orientFeed(median?.settlement_price, item.asset.id, backingId)
  const currentFeed = orientFeed(current?.settlement_price, item.asset.id, backingId)
  const mcrRaw = positiveInt(median?.maintenance_collateral_ratio ?? current?.maintenance_collateral_ratio)
  const mssrRaw = positiveInt(median?.maximum_short_squeeze_ratio ?? current?.maximum_short_squeeze_ratio)
  const icrRaw = positiveInt(median?.initial_collateral_ratio ?? current?.initial_collateral_ratio)
  const ext = bit.options?.extensions ?? {}
  const mcfrRaw = positiveInt(ext.margin_call_fee_ratio)
  const bsrmNum = Number(ext.black_swan_response_method ?? 0)
  const bsrm = (bsrmNum >= 0 && bsrmNum <= 3 ? bsrmNum : 0) as Bsrm
  const scale = 10 ** (precision - backingPrecision)
  const feedCollPerDebt = feed ? (Number(feed.coll) / Number(feed.debt)) * scale : null
  const feedDebtPerColl = feedCollPerDebt ? 1 / feedCollPerDebt : null
  const currentDebtPerColl = currentFeed ? (Number(currentFeed.debt) / Number(currentFeed.coll)) / scale : null

  const positions: CollateralPosition[] = calls.map((raw) => {
    const debt = big(raw.debt)
    const collateral = big(raw.collateral)
    const ratio = feed && debt > 0n ? ratioOf(collateral, debt, feed) : null
    const debtHuman = Number(debt) / 10 ** precision
    const collHuman = Number(collateral) / 10 ** backingPrecision
    const tcrRaw = positiveInt(raw.target_collateral_ratio)
    return {
      id: String(raw.id ?? ""),
      borrower: String(raw.borrower ?? ""),
      debt,
      collateral,
      ratio,
      tcr: tcrRaw ? tcrRaw / 1000 : null,
      callPrice: mcrRaw && collHuman > 0 ? (debtHuman * mcrRaw) / 1000 / collHuman : null,
      swanPrice: mssrRaw && collHuman > 0 ? (debtHuman * mssrRaw) / 1000 / collHuman : null,
      dropToCall: ratio != null && mcrRaw ? Math.max(0, 1 - mcrRaw / 1000 / ratio) : null,
      dropToSwan: ratio != null && mssrRaw ? Math.max(0, 1 - mssrRaw / 1000 / ratio) : null,
    }
  })
  positions.sort((a, b) => (a.ratio ?? Infinity) - (b.ratio ?? Infinity) || a.id.localeCompare(b.id))

  const totalDebt = positions.reduce((sum, row) => sum + row.debt, 0n)
  const totalCollateral = positions.reduce((sum, row) => sum + row.collateral, 0n)
  const aggregateRatio = feed && totalDebt > 0n ? ratioOf(totalCollateral, totalDebt, feed) : null
  const minRatio = positions[0]?.ratio ?? null

  return {
    assetId: item.asset.id,
    symbol: item.asset.symbol,
    precision,
    backingId,
    backingSymbol: backing?.symbol ?? backingId,
    backingPrecision,
    bsrm,
    globallySettled: item.globally,
    individualDebt: big(bit.individual_settlement_debt),
    individualFund: big(bit.individual_settlement_fund),
    settlementFund: big(bit.settlement_fund),
    feed,
    currentFeed,
    feedPublished: bit.current_feed_publication_time ?? null,
    feedCollPerDebt,
    feedDebtPerColl,
    currentDebtPerColl,
    mcrRaw,
    mssrRaw,
    icrRaw,
    mcfrRaw,
    positions,
    truncated: calls.length >= CALL_LIMIT,
    totalDebt,
    totalCollateral,
    aggregateRatio,
    minRatio,
    calledNow: feed && mcrRaw ? positions.filter((row) => isCalled(row, feed, mcrRaw, 0)).length : 0,
    underNow: feed && mssrRaw ? positions.filter((row) => isUnder(row, feed, mssrRaw, 0)).length : 0,
    swanDrop: minRatio != null && mssrRaw ? Math.max(0, 1 - mssrRaw / 1000 / minRatio) : null,
    firstCallDrop: minRatio != null && mcrRaw ? Math.max(0, 1 - mcrRaw / 1000 / minRatio) : null,
    insolventDrop: aggregateRatio != null ? Math.max(0, 1 - 1 / aggregateRatio) : null,
    collateralBts: null,
  }
}

/** Stress table: positions in margin call (CR <= MCR) and below MSSR (CR < MSSR) after each feed drop. */
export function stressTable(asset: CollateralAsset, drops: readonly number[] = STRESS_DROPS): StressRow[] {
  const feed = asset.feed
  return drops.map((drop) => {
    const row: StressRow = {
      drop,
      calledCount: 0,
      calledDebt: 0n,
      calledCollateral: 0n,
      underCount: 0,
      underDebt: 0n,
      underCollateral: 0n,
      aggregateRatio: asset.aggregateRatio != null ? asset.aggregateRatio * (1 - drop / 100) : null,
    }
    if (!feed) return row
    for (const pos of asset.positions) {
      if (asset.mcrRaw && isCalled(pos, feed, asset.mcrRaw, drop)) {
        row.calledCount += 1
        row.calledDebt += pos.debt
        row.calledCollateral += pos.collateral
      }
      if (asset.mssrRaw && isUnder(pos, feed, asset.mssrRaw, drop)) {
        row.underCount += 1
        row.underDebt += pos.debt
        row.underCollateral += pos.collateral
      }
    }
    return row
  })
}

/** Histogram of positions by collateral ratio, with the MSSR and MCR lines as bucket edges. */
export function ratioBuckets(asset: CollateralAsset): Bucket[] {
  const mssr = asset.mssrRaw ? asset.mssrRaw / 1000 : null
  const mcr = asset.mcrRaw ? asset.mcrRaw / 1000 : null
  const buckets: Bucket[] = []
  const add = (key: string, lo: number | null, hi: number | null, kind: Bucket["kind"]) =>
    buckets.push({ key, lo, hi, kind, count: 0, debt: 0n, collateral: 0n })
  add("under100", null, 1, "under")
  if (mssr != null && mssr > 1) add("swan", 1, mssr, "under")
  if (mcr != null) add("call", mssr ?? 1, mcr, "call")
  let lo = mcr ?? 1
  for (const edge of [1.5, 2, 2.5, 3, 4, 5]) {
    if (edge <= lo) continue
    add("lt" + edge, lo, edge, "ok")
    lo = edge
  }
  add("top", lo, null, "ok")
  const feed = asset.feed
  if (!feed) return buckets
  for (const pos of asset.positions) {
    if (pos.ratio == null) continue
    const bucket = pickBucket(buckets, pos, feed, asset)
    bucket.count += 1
    bucket.debt += pos.debt
    bucket.collateral += pos.collateral
  }
  return buckets
}

function pickBucket(buckets: Bucket[], pos: CollateralPosition, feed: FeedRaw, asset: CollateralAsset): Bucket {
  // Exact integer comparisons at the rule lines (100%, MSSR, MCR); floats for the plain edges above MCR.
  if (isUnder(pos, feed, 1000, 0)) return buckets[0]!
  const swan = buckets.find((b) => b.key === "swan")
  if (swan && asset.mssrRaw && isUnder(pos, feed, asset.mssrRaw, 0)) return swan
  const call = buckets.find((b) => b.key === "call")
  if (call && asset.mcrRaw && isCalled(pos, feed, asset.mcrRaw, 0)) return call
  const ratio = pos.ratio ?? 0
  for (const bucket of buckets) {
    if (bucket.kind !== "ok") continue
    if (bucket.hi == null || ratio < bucket.hi) return bucket
  }
  return buckets[buckets.length - 1]!
}

/** CR after the drop <= MCR:  collateral * feedDebt * 1000 * (100 - drop) <= debt * feedColl * MCR * 100 */
export function isCalled(pos: { debt: bigint; collateral: bigint }, feed: FeedRaw, mcrRaw: number, drop: number): boolean {
  return pos.collateral * feed.debt * RATIO_DENOM * BigInt(100 - drop) <= pos.debt * feed.coll * BigInt(mcrRaw) * 100n
}

/** CR after the drop < MSSR:  collateral * feedDebt * 1000 * (100 - drop) < debt * feedColl * MSSR * 100 */
export function isUnder(pos: { debt: bigint; collateral: bigint }, feed: FeedRaw, ratioRaw: number, drop: number): boolean {
  return pos.collateral * feed.debt * RATIO_DENOM * BigInt(100 - drop) < pos.debt * feed.coll * BigInt(ratioRaw) * 100n
}

function ratioOf(collateral: bigint, debt: bigint, feed: FeedRaw): number {
  // CR = (collateral / debt) / (feed.coll / feed.debt) in raw units; the precisions cancel out.
  const num = collateral * feed.debt
  const den = debt * feed.coll
  if (den === 0n) return Infinity
  return Number((num * 1_000_000_000n) / den) / 1_000_000_000
}

type RawPrice = { base?: { amount?: string | number; asset_id?: string }; quote?: { amount?: string | number; asset_id?: string } }

function orientFeed(price: RawPrice | undefined, debtId: string, collId: string): FeedRaw | null {
  if (!price?.base || !price.quote) return null
  const base = big(price.base.amount)
  const quote = big(price.quote.amount)
  if (base <= 0n || quote <= 0n) return null
  if (price.base.asset_id === debtId && price.quote.asset_id === collId) return { debt: base, coll: quote }
  if (price.base.asset_id === collId && price.quote.asset_id === debtId) return { debt: quote, coll: base }
  return null
}

function collateralInBts(asset: CollateralAsset, byId: Map<string, PreparedBitasset>): number | null {
  const amount = Number(asset.totalCollateral) / 10 ** asset.backingPrecision
  if (asset.backingId === "1.3.0") return amount
  const backing = byId.get(asset.backingId)
  if (!backing || backing.bitasset.options?.short_backing_asset !== "1.3.0") return null
  const feed = orientFeed((backing.bitasset.median_feed as FeedLike | undefined)?.settlement_price, backing.asset.id, "1.3.0")
  if (!feed) return null
  return amount * (Number(feed.coll) / Number(feed.debt)) * 10 ** (backing.asset.precision - 5)
}

function positiveInt(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function big(value: unknown): bigint {
  try {
    if (typeof value === "bigint") return value
    if (typeof value === "number") return BigInt(Math.trunc(value))
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim())
  } catch {
    /* fall through */
  }
  return 0n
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
