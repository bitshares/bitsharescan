import {
  formatCallPrice,
  formatCollateralRatio,
  globallySettled,
  individuallySettled,
  mapCallOrder,
  priceRate,
  ratioScale,
} from "./assetPage.ts"
import type { BitAsset, CallRow } from "./assetPage.ts"
import { listAssets } from "./chain.ts"
import { assetSymbol, peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import type { AssetInfo } from "./directory.ts"
import { db } from "./node.ts"

export { formatCallPrice, formatCollateralRatio }

const CALL_LIMIT = 300
const OBJECT_BATCH = 100
const BITASSET_ID_CAP = 20_000
const LIST_ASSET_LIMIT = 100
const LIST_ASSET_PAGE_CAP = 250
const CALL_CONCURRENCY = 4
const CACHE_TTL_MS = 60_000

export type RiskPosition = CallRow & {
  assetId: string
  assetSymbol: string
  assetPrecision: number
  collateralAssetId: string
  collateralSymbol: string
  collateralPrecision: number
  /** Collateral ratio minus this position's MCR. Negative means already past the margin-call line. */
  distance: number | null
  globallySettled: boolean
  individuallySettled: boolean
  truncated: boolean
}

export type SmartAssetRisk = {
  rows: RiskPosition[]
  /** Smart assets that had at least one loaded position. */
  assetsWithPositions: number
  /** Smart assets discovered, including those with no open positions. */
  bitassets: number
  failedSymbols: string[]
  truncatedSymbols: string[]
}

export type PreparedBitasset = {
  asset: AssetInfo
  bitasset: BitAsset
  globally: boolean
  individually: boolean
}

type PreparedAsset = PreparedBitasset

let cache: { at: number; value: Promise<SmartAssetRisk> } | null = null

export function fetchSmartAssetRisk(): Promise<SmartAssetRisk> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value
  const value = loadSmartAssetRisk().catch((error: unknown) => {
    if (cache?.value === value) cache = null
    throw error
  })
  cache = { at: Date.now(), value }
  return value
}

async function loadSmartAssetRisk(): Promise<SmartAssetRisk> {
  const prepared = await loadBitassets()
  const failedSymbols: string[] = []
  const truncatedSymbols: string[] = []
  const callsByAsset = await mapPool(prepared, CALL_CONCURRENCY, async (item) => {
    try {
      const calls = await db<Array<Record<string, unknown>>>("get_call_orders", [item.asset.id, CALL_LIMIT])
      return { item, calls: calls ?? [], error: false }
    } catch {
      failedSymbols.push(item.asset.symbol)
      return { item, calls: [] as Array<Record<string, unknown>>, error: true }
    }
  })

  const rows: RiskPosition[] = []
  for (const entry of callsByAsset) {
    if (entry.error) continue
    const { item, calls } = entry
    if (calls.length >= CALL_LIMIT) truncatedSymbols.push(item.asset.symbol)
    if (!calls.length) continue
    const backing = item.bitasset.options?.short_backing_asset ?? ""
    const collPrec = peekAsset(backing)?.precision ?? 5
    const feedRate = priceRate(item.bitasset.current_feed?.settlement_price)
    const feedMcr = ratioScale(item.bitasset.current_feed?.maintenance_collateral_ratio)
    for (const raw of calls) {
      const call = mapCallOrder(raw, {
        debtPrec: item.asset.precision,
        collPrec,
        feedRate,
        feedMcr,
      })
      const distance = call.ratio != null && call.mcr != null ? call.ratio - call.mcr : null
      rows.push({
        ...call,
        assetId: item.asset.id,
        assetSymbol: item.asset.symbol,
        assetPrecision: item.asset.precision,
        collateralAssetId: backing,
        collateralSymbol: assetSymbol(backing),
        collateralPrecision: collPrec,
        distance,
        globallySettled: item.globally,
        individuallySettled: item.individually,
        truncated: calls.length >= CALL_LIMIT,
      })
    }
  }

  await resolveAccounts(rows.map((row) => row.borrower))
  rows.sort(compareDistance)

  return {
    rows,
    assetsWithPositions: new Set(rows.map((row) => row.assetId)).size,
    bitassets: prepared.length,
    failedSymbols: unique(failedSymbols),
    truncatedSymbols: unique(truncatedSymbols),
  }
}

function compareDistance(a: RiskPosition, b: RiskPosition): number {
  const av = a.distance
  const bv = b.distance
  if (av == null && bv == null) return a.assetSymbol.localeCompare(b.assetSymbol) || a.id.localeCompare(b.id)
  if (av == null) return 1
  if (bv == null) return -1
  if (av !== bv) return av - bv
  return a.assetSymbol.localeCompare(b.assetSymbol) || a.id.localeCompare(b.id)
}

let bitassetCache: { at: number; value: Promise<PreparedAsset[]> } | null = null

/** Shared smart-asset list used by risk, settlements, feeds and open-interest views. */
export function fetchPreparedBitassets(): Promise<PreparedBitasset[]> {
  if (bitassetCache && Date.now() - bitassetCache.at < CACHE_TTL_MS) return bitassetCache.value
  const value = loadBitassets().catch((error: unknown) => {
    if (bitassetCache?.value === value) bitassetCache = null
    throw error
  })
  bitassetCache = { at: Date.now(), value }
  return value
}

async function loadBitassets(): Promise<PreparedAsset[]> {
  const objects = await listBitassetObjects()
  const assets = objects.length ? await assetsFromBitassetObjects(objects) : await listBitassetsViaSymbols()
  return assets
}

/** Bitasset data objects 2.4.N, read in waves of parallel batches (a round trip each) until a whole wave is empty. */
const WAVE_BATCHES = 6

async function listBitassetObjects(): Promise<BitAsset[]> {
  const found: BitAsset[] = []
  const batchSpan = OBJECT_BATCH
  for (let start = 0; start < BITASSET_ID_CAP; start += batchSpan * WAVE_BATCHES) {
    const starts = Array.from({ length: WAVE_BATCHES }, (_, index) => start + index * batchSpan).filter((from) => from < BITASSET_ID_CAP)
    const waves = await Promise.all(
      starts.map((from) => {
        const ids = Array.from({ length: OBJECT_BATCH }, (_, index) => `2.4.${from + index}`)
        return db<Array<BitAsset | null>>("get_objects", [ids]).catch(() => null)
      }),
    )
    if (start === 0 && !waves[0]) return []
    let any = false
    for (const rows of waves) {
      if (!rows) continue
      const present = rows.filter((row): row is BitAsset => !!row && typeof row === "object")
      if (present.length) any = true
      found.push(...present)
    }
    if (!any) break
  }
  return found
}

async function assetsFromBitassetObjects(objects: BitAsset[]): Promise<PreparedAsset[]> {
  const assetIds = unique(objects.map((row) => row.asset_id).filter((id): id is string => !!id))
  await resolveAssets(assetIds)
  const feedIds = objects.flatMap((bit) => [
    bit.options?.short_backing_asset,
    bit.current_feed?.settlement_price?.base.asset_id,
    bit.current_feed?.settlement_price?.quote.asset_id,
  ])
  await resolveAssets(feedIds.filter((id): id is string => !!id))
  const out: PreparedAsset[] = []
  for (const bit of objects) {
    const asset = peekAsset(bit.asset_id)
    if (!asset?.id || !asset.bitasset_data_id) continue
    out.push({
      asset,
      bitasset: bit,
      globally: globallySettled(bit),
      individually: individuallySettled(bit),
    })
  }
  return out
}

async function listBitassetsViaSymbols(): Promise<PreparedAsset[]> {
  const assets: AssetInfo[] = []
  let start = ""
  for (let page = 0; page < LIST_ASSET_PAGE_CAP; page += 1) {
    const rows = await listAssets(start, LIST_ASSET_LIMIT + (start ? 1 : 0))
    const sliced = start && rows[0]?.symbol === start ? rows.slice(1) : rows
    if (!sliced.length) break
    for (const row of sliced) {
      if (row.bitasset_data_id) assets.push(row)
    }
    if (sliced.length < LIST_ASSET_LIMIT) break
    const next = sliced.at(-1)?.symbol
    if (!next || next === start) break
    start = next
  }
  const dataIds = assets.map((asset) => asset.bitasset_data_id).filter((id): id is string => !!id)
  const bits = new Map<string, BitAsset>()
  for (let index = 0; index < dataIds.length; index += OBJECT_BATCH) {
    const chunk = dataIds.slice(index, index + OBJECT_BATCH)
    const rows = await db<Array<BitAsset | null>>("get_objects", [chunk]).catch(() => [])
    for (const row of rows ?? []) {
      if (row?.id) bits.set(row.id, row)
    }
  }
  const feedIds = [...bits.values()].flatMap((bit) => [
    bit.options?.short_backing_asset,
    bit.current_feed?.settlement_price?.base.asset_id,
    bit.current_feed?.settlement_price?.quote.asset_id,
  ])
  await resolveAssets(feedIds.filter((id): id is string => !!id))
  return assets.flatMap((asset) => {
    const bit = bits.get(asset.bitasset_data_id ?? "")
    if (!bit) return []
    return [{
      asset,
      bitasset: bit,
      globally: globallySettled(bit),
      individually: individuallySettled(bit),
    }]
  })
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index] as T, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 0)) }, () => worker()))
  return out
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}
