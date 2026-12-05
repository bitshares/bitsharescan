import { esSearch, objectIndex } from "./es.ts"
import { asBig, toFloat } from "./format.ts"
import { db } from "./node.ts"

/*
 * Smartcoin and prediction-market overview, built from the ES `objects-bitasset` mirror (one query, ~440 docs)
 * plus one `objects-asset` query for symbols/precisions and one batched get_objects for the supplies.
 */

type EsPrice = { base?: { amount?: string | number; asset_id?: string }; quote?: { amount?: string | number; asset_id?: string } }

type EsBitasset = {
  asset_id?: string
  current_feed?: {
    settlement_price?: EsPrice
    maintenance_collateral_ratio?: number
    maximum_short_squeeze_ratio?: number
    initial_collateral_ratio?: number
  }
  current_feed_publication_time?: string
  options?: {
    feed_lifetime_sec?: number
    minimum_feeds?: number
    short_backing_asset?: string
    force_settlement_delay_sec?: number
    maximum_force_settlement_volume?: number
  }
  force_settled_volume?: string | number
  is_prediction_market?: boolean
  settlement_price?: EsPrice
  settlement_fund?: string | number
  individual_settlement_debt?: string | number
  individual_settlement_fund?: string | number
  block_time?: string
}

type EsAssetLite = {
  id?: string
  symbol?: string
  precision?: number
  issuer?: string
  dynamic_asset_data_id?: string
  creation_time?: string
  options?: { flags?: number }
}

export type SettlementStatus = "none" | "global" | "individual"

export type BitassetRow = {
  assetId: string
  symbol: string
  precision: number
  backingId: string
  backingSymbol: string
  backingPrecision: number
  predictionMarket: boolean
  /** Backing units per 1 unit of the asset, from the current (median) feed. */
  feedPrice: number | null
  feedPublished: string | null
  feedAgeSec: number | null
  feedStale: boolean
  feedLifetimeSec: number
  mcr: number | null
  mssr: number | null
  icr: number | null
  settlement: SettlementStatus
  /** Any individual-settlement debt or fund, even when the asset is also globally settled. */
  hasIndividual: boolean
  /** Global-settlement fund, in backing asset (human units). */
  settlementFund: number
  /** Individual-settlement fund, in backing asset (human units). */
  individualFund: number
  /** Debt backed by the individual-settlement fund, in the asset (human units). */
  individualDebt: number
  /** Price at which a global settlement / PM resolution was fixed (backing per asset). */
  settlementPrice: number | null
  /** Human units; null until the supplies have loaded or when unavailable. */
  supply: number | null
  forceSettled: number
  dynamicId: string
}

export type BitassetIndex = {
  rows: BitassetRow[]
  snapshotTime: string | null
  total: number
  predictionMarkets: number
  predictionWithFund: number
  globalSettled: number
  individualSettled: number
  withFund: number
}

function priceRate(price: EsPrice | undefined, precisionOf: (id: string) => number): number | null {
  const base = price?.base
  const quote = price?.quote
  if (!base?.asset_id || !quote?.asset_id) return null
  const b = toFloat(base.amount, precisionOf(base.asset_id))
  const q = toFloat(quote.amount, precisionOf(quote.asset_id))
  if (!(b > 0) || !(q > 0)) return null
  return q / b
}

function ratio(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n / 1000 : null
}

const CACHE_MS = 120_000
let cache: { at: number; value: Promise<BitassetIndex> } | null = null

export function fetchBitassetIndex(): Promise<BitassetIndex> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  const value = loadBitassetIndex().catch((error: unknown) => {
    if (cache?.value === value) cache = null
    throw error
  })
  cache = { at: Date.now(), value }
  return value
}

/** Asset ids (1.3.x) of every prediction market, from the same cached index. */
export async function predictionMarketIds(): Promise<string[]> {
  return (await fetchBitassetIndex()).rows.filter((row) => row.predictionMarket).map((row) => row.assetId)
}

async function loadBitassetIndex(): Promise<BitassetIndex> {
  const bit = await esSearch<EsBitasset>(objectIndex("bitasset"), {
    size: 1000,
    sort: [{ "asset_id.keyword": "asc" }],
    _source: {
      excludes: ["feeds", "feeds_object", "median_feed", "current_maintenance_collateralization", "current_initial_collateralization"],
    },
  })
  const docs = (bit.hits?.hits ?? []).map((hit) => hit._source).filter((doc): doc is EsBitasset => !!doc?.asset_id)
  const wanted = new Set<string>()
  for (const doc of docs) {
    wanted.add(doc.asset_id!)
    if (doc.options?.short_backing_asset) wanted.add(doc.options.short_backing_asset)
  }
  const assetData = await esSearch<EsAssetLite>(objectIndex("asset"), {
    size: wanted.size + 50,
    query: { terms: { "id.keyword": [...wanted] } },
    _source: ["id", "symbol", "precision", "dynamic_asset_data_id"],
  })
  const assets = new Map<string, EsAssetLite>()
  for (const hit of assetData.hits?.hits ?? []) if (hit._source?.id) assets.set(hit._source.id, hit._source)
  const precisionOf = (id: string) => assets.get(id)?.precision ?? 0
  const now = Date.now()

  let snapshot = 0
  const rows: BitassetRow[] = docs.map((doc) => {
    const assetId = doc.asset_id!
    const asset = assets.get(assetId)
    const backingId = doc.options?.short_backing_asset ?? "1.3.0"
    const backing = assets.get(backingId)
    const pm = Boolean(doc.is_prediction_market)
    const settlementPrice = priceRate(doc.settlement_price, precisionOf)
    const fund = toFloat(doc.settlement_fund, backing?.precision ?? 0)
    const indFund = toFloat(doc.individual_settlement_fund, backing?.precision ?? 0)
    const indDebt = toFloat(doc.individual_settlement_debt, asset?.precision ?? 0)
    const global = settlementPrice != null || asBig(doc.settlement_fund ?? 0) > 0n
    const anyIndividual = asBig(doc.individual_settlement_debt ?? 0) > 0n || asBig(doc.individual_settlement_fund ?? 0) > 0n
    const individual = !global && anyIndividual
    const published = doc.current_feed_publication_time ?? null
    const publishedMs = published ? Date.parse(`${published}Z`) : Number.NaN
    const ageSec = Number.isFinite(publishedMs) ? Math.max(0, Math.round((now - publishedMs) / 1000)) : null
    const lifetime = doc.options?.feed_lifetime_sec ?? 0
    const feedPrice = priceRate(doc.current_feed?.settlement_price, precisionOf)
    const snap = Date.parse(`${doc.block_time ?? ""}Z`)
    if (Number.isFinite(snap) && snap > snapshot) snapshot = snap
    return {
      assetId,
      symbol: asset?.symbol ?? assetId,
      precision: asset?.precision ?? 0,
      backingId,
      backingSymbol: backing?.symbol ?? backingId,
      backingPrecision: backing?.precision ?? 0,
      predictionMarket: pm,
      feedPrice,
      feedPublished: published,
      feedAgeSec: ageSec,
      feedLifetimeSec: lifetime,
      feedStale: !pm && !global && feedPrice != null && lifetime > 0 && ageSec != null && ageSec > lifetime,
      mcr: ratio(doc.current_feed?.maintenance_collateral_ratio),
      mssr: ratio(doc.current_feed?.maximum_short_squeeze_ratio),
      icr: ratio(doc.current_feed?.initial_collateral_ratio),
      settlement: global ? "global" : individual ? "individual" : "none",
      hasIndividual: anyIndividual,
      settlementFund: fund,
      individualFund: indFund,
      individualDebt: indDebt,
      settlementPrice,
      supply: null,
      forceSettled: toFloat(doc.force_settled_volume, asset?.precision ?? 0),
      dynamicId: asset?.dynamic_asset_data_id ?? "",
    }
  })

  // One batched call for every supply. It is optional: the table is complete without it.
  try {
    const ids = [...new Set(rows.map((row) => row.dynamicId).filter(Boolean))]
    const dyn = ids.length ? await db<Array<{ id: string; current_supply?: string | number } | null>>("get_objects", [ids]) : []
    const supply = new Map<string, string | number>()
    for (const entry of dyn ?? []) if (entry?.id) supply.set(entry.id, entry.current_supply ?? 0)
    for (const row of rows) {
      const raw = supply.get(row.dynamicId)
      if (raw != null) row.supply = toFloat(raw, row.precision)
    }
  } catch {
    /* supplies stay null */
  }

  return {
    rows,
    snapshotTime: snapshot ? new Date(snapshot).toISOString().slice(0, 19) : null,
    total: rows.length,
    predictionMarkets: rows.filter((row) => row.predictionMarket).length,
    predictionWithFund: rows.filter((row) => row.predictionMarket && row.settlementFund > 0).length,
    globalSettled: rows.filter((row) => row.settlement === "global" && !row.predictionMarket).length,
    individualSettled: rows.filter((row) => row.hasIndividual).length,
    withFund: rows.filter((row) => row.settlementFund > 0).length,
  }
}
