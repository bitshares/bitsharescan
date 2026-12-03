import { priceOfAssetInBts, type FullAccount, type LimitOrder } from "./chain.ts"
import type { CreditDeal, CreditOffer, SametFund, Ticket } from "./defi.ts"
import { peekAsset, resolveAssets } from "./directory.ts"
import { asBig } from "./format.ts"
import { coreSymbol } from "./network.ts"
import { db } from "./node.ts"
import { pool } from "./utils.ts"

export type ExtraCategory = "orders" | "shares" | "tickets" | "credit" | "vesting" | "collateral" | "debt" | "funds"

export type ExtraValue = {
  /** BTS value of the rows that could be priced. */
  bts: number
  usd: number
  /** Distinct assets that had a balance here but no price. */
  unpriced: string[]
  /** Number of underlying objects (orders, pools, tickets, offers and deals). */
  count: number
}

export type AccountExtras = Record<ExtraCategory, ExtraValue>

type BalanceRow = { asset_type: string; balance: string | number }
type PoolRow = {
  id: string
  asset_a: string
  asset_b: string
  balance_a: string | number
  balance_b: string | number
  share_asset: string
}

/** These by-account calls return at most 101 rows per request, so page on with the last id as the start. */
async function allByAccount<T extends { id: string }>(method: string, account: string): Promise<T[]> {
  const out: T[] = []
  let start: string | undefined
  for (let page = 0; page < 60; page += 1) {
    const rows = (await db<T[]>(method, start ? [account, 101, start] : [account, 101])) ?? []
    const fresh = start && rows[0]?.id === start ? rows.slice(1) : rows
    out.push(...fresh)
    const next = rows[rows.length - 1]?.id
    if (rows.length < 101 || !next || next === start) break
    start = next
  }
  return out
}

function empty(): ExtraValue {
  return { bts: 0, usd: 0, unpriced: [], count: 0 }
}

/** Sums raw amounts by asset, prices each asset once and returns the BTS and USD totals. */
class Tally {
  private raw = new Map<string, number>()
  count = 0

  add(assetId: string, amount: number) {
    if (!(amount > 0)) return
    this.raw.set(assetId, (this.raw.get(assetId) ?? 0) + amount)
  }

  async value(btsUsd: number, prices: (symbol: string) => Promise<number | null>): Promise<ExtraValue> {
    const out = empty()
    out.count = this.count
    const core = coreSymbol()
    await resolveAssets([...this.raw.keys()]).catch(() => undefined)
    for (const [assetId, amount] of this.raw) {
      const asset = peekAsset(assetId)
      if (!asset) {
        out.unpriced.push(assetId)
        continue
      }
      const price = asset.symbol === core ? 1 : await prices(asset.symbol)
      if (price == null) {
        out.unpriced.push(asset.symbol)
        continue
      }
      out.bts += (amount / 10 ** asset.precision) * price
    }
    out.usd = Number.isFinite(btsUsd) && btsUsd > 0 ? out.bts * btsUsd : 0
    return out
  }
}

/**
 * Value held by an account outside its balance list: funds escrowed on open limit orders,
 * liquidity-pool shares, locked tickets, and Credit funds lent out.
 * `pricedAssets` are wallet assets that already have a price in the wallet total; if one is a share asset it is not counted again.
 */
export async function fetchAccountExtras(
  accountId: string,
  balances: BalanceRow[],
  orders: LimitOrder[],
  position: Pick<FullAccount, 'vesting_balances' | 'call_orders'>,
  btsUsd: number,
  pricedAssets: Set<string>,
): Promise<AccountExtras> {
  const cache = new Map<string, Promise<number | null>>()
  const prices = (symbol: string) => {
    let hit = cache.get(symbol)
    if (!hit) {
      hit = priceOfAssetInBts(symbol).catch(() => null)
      cache.set(symbol, hit)
    }
    return hit
  }

  // Open orders: placing an order moves the sold amount off the balance onto the order (for_sale is what is left).
  const orderTally = new Tally()
  for (const order of orders) {
    orderTally.add(order.sell_price.base.asset_id, Number(asBig(order.for_sale)))
    orderTally.count += 1
  }

  // LP shares: the share asset sits in the wallet; the holder's claim is balance / supply of each reserve.
  const shareTally = new Tally()
  const held = balances.filter((row) => asBig(row.balance) !== 0n && !pricedAssets.has(row.asset_type))
  if (held.length) {
    const ids = held.map((row) => row.asset_type)
    const found: PoolRow[] = []
    for (let i = 0; i < ids.length; i += 50) {
      const part = await db<Array<PoolRow | null>>("get_liquidity_pools_by_share_asset", [ids.slice(i, i + 50), 50, false]).catch(() => [])
      for (const row of part ?? []) if (row) found.push(row)
    }
    // Balances that are not pool share assets come back as null and are skipped.
    const byShare = new Map(found.map((row) => [row.share_asset, row]))
    const shareIds = held.map((row) => row.asset_type).filter((id) => byShare.has(id))
    if (shareIds.length) {
      await resolveAssets(shareIds).catch(() => undefined)
      const dynIds = shareIds.map((id) => peekAsset(id)?.dynamic_asset_data_id).filter((id): id is string => !!id)
      const dyn = dynIds.length ? await db<Array<{ id: string; current_supply?: string | number } | null>>("get_objects", [dynIds]).catch(() => []) : []
      const supply = new Map((dyn ?? []).filter((row): row is NonNullable<typeof row> => !!row).map((row) => [row.id, Number(asBig(row.current_supply ?? 0))]))
      for (const row of held) {
        const poolRow = byShare.get(row.asset_type)
        if (!poolRow) continue
        const total = supply.get(peekAsset(row.asset_type)?.dynamic_asset_data_id ?? "") ?? 0
        if (!(total > 0)) continue
        const part = Number(asBig(row.balance)) / total
        shareTally.add(poolRow.asset_a, Number(asBig(poolRow.balance_a)) * part)
        shareTally.add(poolRow.asset_b, Number(asBig(poolRow.balance_b)) * part)
        shareTally.count += 1
      }
    }
  }

  // Tickets: ticket_create takes the amount off the balance and the ticket object holds it.
  const ticketTally = new Tally()
  const tickets = await allByAccount<Ticket>("get_tickets_by_account", accountId).catch(() => [] as Ticket[])
  for (const ticket of tickets) {
    ticketTally.add(ticket.amount.asset_id, Number(asBig(ticket.amount.amount)))
    ticketTally.count += 1
  }

  // Credit lent: unlent funds sit in the offer; lent funds are a claim on the borrower until repaid.
  const creditTally = new Tally()
  const offers = await allByAccount<CreditOffer>("get_credit_offers_by_owner", accountId).catch(() => [] as CreditOffer[])
  for (const offer of offers) {
    creditTally.add(offer.asset_type, Number(asBig(offer.current_balance)))
    creditTally.count += 1
  }
  const deals = await allByAccount<CreditDeal>("get_credit_deals_by_offer_owner", accountId).catch(() => [] as CreditDeal[])
  for (const deal of deals) {
    creditTally.add(deal.debt_asset, Number(asBig(deal.debt_amount)))
    creditTally.count += 1
  }

  // Vesting balances (1.13.x) are objects separate from the wallet; the whole unclaimed balance counts.
  const vestingTally = new Tally()
  let vesting = position.vesting_balances
  if (!vesting) vesting = await db<NonNullable<FullAccount["vesting_balances"]>>("get_vesting_balances", [accountId]).catch(() => [])
  for (const row of vesting ?? []) {
    if (!row.balance) continue
    vestingTally.add(row.balance.asset_id, Number(asBig(row.balance.amount)))
    vestingTally.count += 1
  }

  // Margin positions (1.8.x): collateral is escrowed on the call order, in call_price.base; debt is owed in call_price.quote.
  const collateralTally = new Tally()
  const debtTally = new Tally()
  for (const row of position.call_orders ?? []) {
    const collateralAsset = row.call_price?.base?.asset_id
    const debtAsset = row.call_price?.quote?.asset_id
    if (!collateralAsset || !debtAsset) continue
    collateralTally.add(collateralAsset, Number(asBig(row.collateral ?? 0)))
    debtTally.add(debtAsset, Number(asBig(row.debt ?? 0)))
    collateralTally.count += 1
    debtTally.count += 1
  }

  // SameT funds: the fund object holds the balance. unpaid_amount is only non-zero inside a flash-loan transaction, so it is not an outstanding loan.
  const fundTally = new Tally()
  const funds = await db<SametFund[]>("get_samet_funds_by_owner", [accountId]).catch(() => [] as SametFund[])
  for (const fund of funds ?? []) {
    fundTally.add(fund.asset_type, Number(asBig(fund.balance)))
    fundTally.count += 1
  }

  const tallies = { orders: orderTally, shares: shareTally, tickets: ticketTally, credit: creditTally, vesting: vestingTally, collateral: collateralTally, debt: debtTally, funds: fundTally }
  // Raw amounts are converted with each asset's precision after summing.
  const out = {} as AccountExtras
  await pool(Object.entries(tallies) as Array<[ExtraCategory, Tally]>, 4, async ([key, tally]) => {
    out[key] = await tally.value(btsUsd, async (symbol) => prices(symbol))
  })
  return out
}
