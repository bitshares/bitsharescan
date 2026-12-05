import { fetchAllDeals, fetchAllFunds, fetchAllOffers } from "./defi.ts"
import type { CreditDeal, CreditOffer, Pool, SametFund } from "./defi.ts"
import { peekAsset, resolveAssets } from "./directory.ts"
import { asBig } from "./format.ts"
import { db } from "./node.ts"

const PAGE = 100
const MAX_PAGES = 30

export type AssetExposure = {
  id: string
  symbol: string
  precision: number
  offers: number
  offersEnabled: number
  /** Unborrowed balance still sitting in the asset's credit offers (raw units). */
  available: bigint
  /** Debt outstanding in this asset (raw units). */
  borrowed: bigint
  deals: number
  /** This asset locked as collateral in other assets' deals (raw units). */
  collateral: bigint
  collateralDeals: number
  funds: number
  fundBalance: bigint
  fundUnpaid: bigint
  pools: number
  /** This asset's balance across the liquidity pools it is in (raw units). */
  poolBalance: bigint
}

/** Walk a by-asset method. The start id is inclusive, so the last row of a full page is the next start. */
async function walk<T extends { id: string }>(method: string, asset: string): Promise<T[]> {
  const out: T[] = []
  let start: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await db<T[]>(method, start ? [asset, PAGE, start] : [asset, PAGE])
    if (!rows?.length) break
    const fresh = start && rows[0]?.id === start ? rows.slice(1) : rows
    out.push(...fresh)
    if (rows.length < PAGE) break
    const next = rows[rows.length - 1]?.id
    if (!next || next === start) break
    start = next
  }
  return out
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

export async function fetchAssetExposure(assetId: string): Promise<AssetExposure> {
  const [offers, debtDeals, collateralDeals, funds, pools] = await Promise.all([
    walk<CreditOffer>("get_credit_offers_by_asset", assetId),
    walk<CreditDeal>("get_credit_deals_by_debt_asset", assetId),
    walk<CreditDeal>("get_credit_deals_by_collateral_asset", assetId),
    walk<SametFund>("get_samet_funds_by_asset", assetId),
    walk<Pool>("get_liquidity_pools_by_one_asset", assetId),
  ])
  const sum = <T,>(rows: T[], pick: (row: T) => string | number) => rows.reduce((total, row) => total + asBig(pick(row)), 0n)
  return {
    id: assetId,
    symbol: peekAsset(assetId)?.symbol ?? assetId,
    precision: peekAsset(assetId)?.precision ?? 5,
    offers: offers.length,
    offersEnabled: offers.filter((row) => row.enabled).length,
    available: sum(offers, (row) => row.current_balance),
    borrowed: sum(debtDeals, (row) => row.debt_amount),
    deals: debtDeals.length,
    collateral: sum(collateralDeals, (row) => row.collateral_amount),
    collateralDeals: collateralDeals.length,
    funds: funds.length,
    fundBalance: sum(funds, (row) => row.balance),
    fundUnpaid: sum(funds, (row) => row.unpaid_amount),
    pools: pools.length,
    poolBalance: sum(pools, (pool) => (pool.asset_a === assetId ? pool.balance_a : pool.balance_b)),
  }
}

/**
 * Per-asset lending exposure. The asset list comes from the offer, deal and SameT lists the Lending page already
 * loaded (the node has no "which assets are lent" call); every figure then comes from the by-asset node methods.
 */
export async function fetchLendingExposure(): Promise<AssetExposure[]> {
  const [offers, deals, funds] = await Promise.all([fetchAllOffers(), fetchAllDeals(), fetchAllFunds()])
  const ids = [...new Set([
    ...offers.map((row) => row.asset_type),
    ...deals.flatMap((row) => [row.debt_asset, row.collateral_asset]),
    ...funds.map((row) => row.asset_type),
  ])]
  await resolveAssets(ids)
  const rows = await mapPool(ids, 4, fetchAssetExposure)
  return rows
    .map((row) => ({ ...row, symbol: peekAsset(row.id)?.symbol ?? row.id, precision: peekAsset(row.id)?.precision ?? 5 }))
    .sort((a, b) => b.deals + b.collateralDeals + b.offers - (a.deals + a.collateralDeals + a.offers) || a.symbol.localeCompare(b.symbol))
}
