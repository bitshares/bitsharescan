import { exchangeAccounts, tagsForAccount } from "./labels.ts"
import { resolveAccounts } from "./directory.ts"
import { esSearch, esTotal, monthIndexes, objectIndex } from "./es.ts"
import { parseChainTime } from "./format.ts"

/**
 * BTS flows through labelled exchange wallets and the largest unlabelled holders, from ES transfer operations (type 0).
 * Every BTS transfer of the last 30 days is loaded (about 1,300 of them), so flows, the busiest accounts and the
 * biggest single transfers all come from the same set.
 *
 * Every operation is indexed once per account it involves, so a transfer appears twice (sender and receiver). The PAYER
 * filter keeps only the copy whose indexed account is the fee payer, which for a transfer is the sender, so each transfer
 * is counted exactly once. The amount lives in `op_object.amount_` (not `amount`). Amounts are whole BTS.
 *
 * These are on-chain transfers between accounts, not an exchange's own ledger: deposit addresses that are not labelled
 * are invisible, and a transfer between two wallets of one venue is internal and left out of that venue's net.
 */

const CORE = "1.3.0"
const DAY = 86_400_000
export const FLOW_DAYS = 30
export const FLOW_WINDOWS = ["24h", "7d", "30d"] as const
export type FlowWindow = (typeof FLOW_WINDOWS)[number]
const WINDOW_MS: Record<FlowWindow, number> = { "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY }

const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}

const MAX_ROWS = 10_000
/** Largest unlabelled BTS holders followed as "whales". */
const WHALES = 15

export type FlowTransfer = {
  time: number
  from: string
  to: string
  /** Whole BTS. */
  amount: number
  trx: string
  block: number
}

export type FlowEntity = {
  id: string
  name: string
  kind: "exchange" | "whale"
  /** Venue for exchanges; the account name for whales. */
  venue: string
  /** Whales only: current BTS balance (whole BTS). */
  balance?: number
}

export type FlowTotals = { inflow: number; outflow: number; net: number; inCount: number; outCount: number }

export type FlowSource = {
  entities: FlowEntity[]
  transfers: FlowTransfer[]
  /** Newest transfer time, ms. */
  newest: number
  start: number
  end: number
  total: number
  truncated: boolean
}

const EMPTY: FlowTotals = { inflow: 0, outflow: 0, net: 0, inCount: 0, outCount: 0 }

export async function fetchFlowSource(): Promise<FlowSource> {
  const exchanges = exchangeAccounts()
  const exchangeIds = new Set(exchanges.map((row) => row.id))
  // Top BTS holders that are neither exchanges nor system accounts.
  const top = await esSearch<{ owner_?: string; balance?: string | number }>(objectIndex("balance"), {
    size: 60,
    track_total_hits: false,
    query: { bool: { filter: [{ term: { asset_type: CORE } }, { range: { balance: { gt: 0 } } }] } },
    sort: [{ balance: "desc" }],
    _source: ["owner_", "balance"],
  })
  const whales: Array<{ id: string; balance: number }> = []
  for (const hit of top.hits?.hits ?? []) {
    const id = hit._source?.owner_ ?? ""
    if (!id || exchangeIds.has(id)) continue
    if (tagsForAccount(id).some((tag) => tag.kind === "system")) continue
    whales.push({ id, balance: Number(hit._source?.balance ?? 0) / 1e5 })
    if (whales.length >= WHALES) break
  }
  await resolveAccounts([...exchangeIds, ...whales.map((row) => row.id)])
  const entities: FlowEntity[] = [
    ...exchanges.map((row) => ({ id: row.id, name: row.name, kind: "exchange" as const, venue: row.venue })),
    ...whales.map((row) => ({ id: row.id, name: row.id, kind: "whale" as const, venue: row.id, balance: row.balance })),
  ]

  const end = new Date()
  // Align the window start to a UTC day so the daily chart has 30 whole days plus today.
  const startMs = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()) - (FLOW_DAYS - 1) * DAY
  const start = new Date(Math.min(startMs, end.getTime() - 30 * DAY))
  const stamp = (date: Date) => date.toISOString().slice(0, 19)
  const data = await esSearch<{
    block_data?: { block_time?: string; block_num?: number; trx_id?: string }
    operation_history?: { op_object?: { from?: string; to?: string; amount_?: { amount?: number | string } } }
  }>(monthIndexes(start, end), {
    size: MAX_ROWS,
    track_total_hits: true,
    sort: [{ "block_data.block_time": "desc" }],
    _source: [
      "block_data.block_time",
      "block_data.block_num",
      "block_data.trx_id",
      "operation_history.op_object.from",
      "operation_history.op_object.to",
      "operation_history.op_object.amount_",
    ],
    query: {
      bool: {
        filter: [
          { range: { "block_data.block_time": { gte: stamp(start), lte: stamp(end) } } },
          { term: { operation_type: 0 } },
          { term: { "operation_history.op_object.amount_.asset_id": CORE } },
          PAYER,
        ],
      },
    },
  })
  const total = esTotal(data).value
  const transfers: FlowTransfer[] = []
  for (const hit of data.hits?.hits ?? []) {
    const src = hit._source
    const body = src?.operation_history?.op_object
    const time = parseChainTime(src?.block_data?.block_time)
    const raw = Number(body?.amount_?.amount ?? 0)
    if (!body?.from || !body.to || !Number.isFinite(time) || !(raw > 0)) continue
    transfers.push({ time, from: body.from, to: body.to, amount: raw / 1e5, trx: src?.block_data?.trx_id ?? "", block: src?.block_data?.block_num ?? 0 })
  }
  transfers.sort((a, b) => b.time - a.time)
  // Resolve names for what the page shows: the largest transfers and the busiest accounts.
  const volume = new Map<string, number>()
  for (const row of transfers) {
    volume.set(row.from, (volume.get(row.from) ?? 0) + row.amount)
    volume.set(row.to, (volume.get(row.to) ?? 0) + row.amount)
  }
  const busiest = [...volume.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([id]) => id)
  const largest = [...transfers].sort((a, b) => b.amount - a.amount).slice(0, 80).flatMap((row) => [row.from, row.to])
  await resolveAccounts([...busiest, ...largest])
  return { entities, transfers, newest: transfers[0]?.time ?? 0, start: start.getTime(), end: end.getTime(), total, truncated: total > data.hits!.hits!.length }
}

function add(totals: FlowTotals, amount: number, inbound: boolean) {
  if (inbound) {
    totals.inflow += amount
    totals.inCount += 1
  } else {
    totals.outflow += amount
    totals.outCount += 1
  }
  totals.net = totals.inflow - totals.outflow
}

export type FlowRow = FlowTotals & {
  key: string
  label: string
  kind: "exchange" | "whale"
  /** Venue rows: the labelled wallets rolled into it. */
  accounts: string[]
  /** Transfers between two wallets of the same venue; not part of its inflow or outflow. */
  internal: number
}

export type FlowSummary = {
  window: FlowWindow
  /** All exchanges together; moves between two exchanges cancel out and are left out. */
  exchanges: FlowTotals
  whales: FlowTotals
  venues: FlowRow[]
  accounts: FlowRow[]
  whaleRows: FlowRow[]
  /** Unlabelled accounts that moved the most BTS (in + out), largest first. */
  movers: FlowRow[]
  /** All BTS moved in the window (one count per transfer) and how much of it touched a labelled exchange. */
  all: { amount: number; count: number; exchangeAmount: number; exchangeCount: number }
}

export function summarizeFlows(source: FlowSource, window: FlowWindow, now = source.end): FlowSummary {
  const since = now - WINDOW_MS[window]
  const byId = new Map(source.entities.map((row) => [row.id, row]))
  const venueOf = (id: string) => {
    const row = byId.get(id)
    return row?.kind === "exchange" ? row.venue : null
  }
  const accountRows = new Map<string, FlowRow>()
  const venueRows = new Map<string, FlowRow>()
  const whaleRows = new Map<string, FlowRow>()
  const rowFor = (map: Map<string, FlowRow>, key: string, label: string, kind: "exchange" | "whale") => {
    let row = map.get(key)
    if (!row) {
      row = { ...EMPTY, key, label, kind, accounts: [], internal: 0 }
      map.set(key, row)
    }
    return row
  }
  for (const entity of source.entities) {
    if (entity.kind === "exchange") {
      rowFor(accountRows, entity.id, entity.name, "exchange")
      const venue = rowFor(venueRows, entity.venue, entity.venue, "exchange")
      venue.accounts.push(entity.name)
    } else {
      rowFor(whaleRows, entity.id, entity.name, "whale")
    }
  }
  const exchanges = { ...EMPTY }
  const whales = { ...EMPTY }
  const moverRows = new Map<string, FlowRow>()
  const all = { amount: 0, count: 0, exchangeAmount: 0, exchangeCount: 0 }
  for (const row of source.transfers) {
    if (row.time < since || row.time > now) continue
    if (row.from === row.to) continue
    all.amount += row.amount
    all.count += 1
    if (venueOf(row.from) || venueOf(row.to)) {
      all.exchangeAmount += row.amount
      all.exchangeCount += 1
    }
    if (!venueOf(row.from)) add(rowFor(moverRows, row.from, row.from, "whale"), row.amount, false)
    if (!venueOf(row.to)) add(rowFor(moverRows, row.to, row.to, "whale"), row.amount, true)
    const fromEntity = byId.get(row.from)
    const toEntity = byId.get(row.to)
    const fromVenue = venueOf(row.from)
    const toVenue = venueOf(row.to)
    if (fromEntity) {
      const map = fromEntity.kind === "exchange" ? accountRows : whaleRows
      add(rowFor(map, fromEntity.id, fromEntity.name, fromEntity.kind), row.amount, false)
    }
    if (toEntity) {
      const map = toEntity.kind === "exchange" ? accountRows : whaleRows
      add(rowFor(map, toEntity.id, toEntity.name, toEntity.kind), row.amount, true)
    }
    if (fromVenue && toVenue && fromVenue === toVenue) {
      venueRows.get(fromVenue)!.internal += 1
    } else {
      if (fromVenue) add(rowFor(venueRows, fromVenue, fromVenue, "exchange"), row.amount, false)
      if (toVenue) add(rowFor(venueRows, toVenue, toVenue, "exchange"), row.amount, true)
    }
    // Exchange-wide totals: a transfer between two different exchanges is neither a deposit nor a withdrawal overall.
    if (fromVenue && toVenue) continue
    if (toVenue) add(exchanges, row.amount, true)
    if (fromVenue) add(exchanges, row.amount, false)
    // Whale totals: only against accounts that are not themselves followed, so whale-to-whale moves do not cancel into noise.
    if (fromEntity?.kind === "whale" && toEntity?.kind === "whale") continue
    if (fromEntity?.kind === "whale") add(whales, row.amount, false)
    if (toEntity?.kind === "whale") add(whales, row.amount, true)
  }
  const sort = (rows: Iterable<FlowRow>) => [...rows].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || b.inflow + b.outflow - (a.inflow + a.outflow))
  return {
    window,
    exchanges,
    whales,
    venues: sort(venueRows.values()),
    accounts: sort(accountRows.values()),
    whaleRows: [...whaleRows.values()].sort((a, b) => (byId.get(b.key)?.balance ?? 0) - (byId.get(a.key)?.balance ?? 0)),
    movers: [...moverRows.values()].sort((a, b) => b.inflow + b.outflow - (a.inflow + a.outflow)).slice(0, 15),
    all,
  }
}

export type DailyFlow = { date: string; inflow: number; outflow: number; net: number }

/** Daily net for one venue, all exchanges (`""`) or the followed whales (`"whales"`), over whole UTC days. */
export function dailyFlows(source: FlowSource, scope: string, now = source.end): DailyFlow[] {
  const byId = new Map(source.entities.map((row) => [row.id, row]))
  const todayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate())
  const days = new Map<number, DailyFlow>()
  for (let i = FLOW_DAYS - 1; i >= 0; i -= 1) {
    const day = todayStart - i * DAY
    days.set(day, { date: new Date(day).toISOString().slice(0, 10), inflow: 0, outflow: 0, net: 0 })
  }
  for (const row of source.transfers) {
    if (row.from === row.to) continue
    const day = Math.floor(row.time / DAY) * DAY
    const bucket = days.get(day)
    if (!bucket) continue
    const from = byId.get(row.from)
    const to = byId.get(row.to)
    const inside = (entity: FlowEntity | undefined) => {
      if (!entity) return false
      if (scope === "whales") return entity.kind === "whale"
      if (entity.kind !== "exchange") return false
      return scope === "" || entity.venue === scope
    }
    const fromIn = inside(from)
    const toIn = inside(to)
    // Moves inside the scope (a venue's own wallets, or two followed whales) are internal.
    if (fromIn && toIn) continue
    // For the all-exchanges scope, a move between two different venues is not a deposit or withdrawal overall.
    if (scope === "" && from?.kind === "exchange" && to?.kind === "exchange") continue
    if (toIn) {
      bucket.inflow += row.amount
    } else if (fromIn) {
      bucket.outflow += row.amount
    }
    bucket.net = bucket.inflow - bucket.outflow
  }
  return [...days.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value)
}

export function largestTransfers(source: FlowSource, window: FlowWindow, limit = 15, now = source.end): FlowTransfer[] {
  const since = now - WINDOW_MS[window]
  const byId = new Map(source.entities.map((row) => [row.id, row]))
  const venue = (id: string) => {
    const row = byId.get(id)
    return row?.kind === "exchange" ? row.venue : null
  }
  return source.transfers
    .filter((row) => {
      if (row.time < since || row.from === row.to) return false
      const a = venue(row.from)
      const b = venue(row.to)
      return !(a && b && a === b) && (a != null || b != null)
    })
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
}
