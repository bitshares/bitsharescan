import { lookupAccountPrefix, lookupAssetPrefix, lookupBalanceObjects, lookupKey, type BalanceObject } from "./chain.ts"
import { searchTxIdPrefix } from "./history.ts"
import { knownAccountsMatching } from "./labels.ts"
import { accountLabel, peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import { addressPrefix } from "./network.ts"
import { db } from "./node.ts"
import { formatRaw } from "./format.ts"
import { routeForObject } from "./utils.ts"

function isPublicKey(value: string) {
  return value.startsWith(addressPrefix()) && value.length >= addressPrefix().length + 40
}

/** A Graphene address: the prefix plus base58 of a 20-byte hash and a 4-byte checksum (about 33 characters). */
export function isAddress(value: string) {
  const prefix = addressPrefix()
  if (!value.startsWith(prefix)) return false
  return /^[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(value.slice(prefix.length))
}

export async function quickRoute(raw: string): Promise<string | null> {
  const q = raw.trim()
  if (!q) return null
  if (/^\d+$/.test(q)) return `/block/${Number(q)}`
  if (/^(0x)?[0-9a-fA-F]{40}$/.test(q)) return `/tx/${q.replace(/^0x/i, "").toLowerCase()}`
  if (/^\d+\.\d+\.\d+$/.test(q)) return routeForObject(q)
  if (isAddress(q)) {
    const rows = await lookupBalanceObjects(q).catch(() => [] as BalanceObject[])
    if (rows.length === 1) return `/object/${rows[0]!.id}`
    return null
  }
  if (isPublicKey(q)) {
    const ids = await lookupKey(q)
    if (ids.length === 1) return `/account/${accountLabel(ids[0]).startsWith("1.2.") ? ids[0] : accountLabel(ids[0])}`
    return null
  }
  const lower = q.toLowerCase()
  const [accounts, assets] = await Promise.all([
    db<Array<[string, string]>>("lookup_accounts", [lower, 1]),
    db<Array<{ symbol: string } | null>>("lookup_asset_symbols", [[q, q.toUpperCase()]]),
  ])
  const accountHit = accounts?.[0]?.[0] === lower ? accounts[0][0] : null
  const assetHit = assets?.find((row) => row && row.symbol.toLowerCase() === lower)?.symbol ?? null
  if (accountHit && assetHit && q === lower) return null
  if (accountHit && q === lower) return `/account/${accountHit}`
  if (assetHit) return `/asset/${assetHit}`
  if (accountHit) return `/account/${accountHit}`
  return null
}

export async function searchDirectory(raw: string) {
  const q = raw.trim()
  const txPrefix = txPrefixOf(q)
  const address = isAddress(q)
  const [accounts, assets, keys, txs, balances] = await Promise.all([
    q && !address ? lookupAccountPrefix(q, 12) : Promise.resolve([]),
    q ? lookupAssetPrefix(q, 12) : Promise.resolve([]),
    isPublicKey(q) ? lookupKey(q) : Promise.resolve([]),
    txPrefix ? searchTxIdPrefix(txPrefix).catch(() => [] as string[]) : Promise.resolve([] as string[]),
    address ? lookupBalanceObjects(q).catch(() => [] as BalanceObject[]) : Promise.resolve([] as BalanceObject[]),
  ])
  await Promise.all([
    resolveAccounts(accounts.map((row) => row[1])),
    resolveAssets(assets.map((asset) => asset.id)),
  ])
  return {
    accounts: accounts.filter(([name]) => name.startsWith(q.toLowerCase())),
    assets: assets.filter((asset) => peekAsset(asset.id)?.symbol),
    keys,
    txs,
    balances,
    address,
  }
}


export type SearchFilter = "all" | "account" | "asset" | "block" | "tx" | "object" | "key"

export type SuggestKind = "account" | "asset" | "block" | "tx" | "object"

export type SuggestItem = {
  kind: SuggestKind
  label: string
  sub?: string
  to: string
  params?: Record<string, string | number>
  /** Exact symbol/name/id match: sorted to the top. */
  exact?: boolean
}

export type SuggestGroup = {
  kind: SuggestKind
  title: string
  items: SuggestItem[]
}

export type SuggestResult = {
  groups: SuggestGroup[]
  /** Shown when there is nothing to pick, e.g. how to search a transaction by id. */
  message?: string
}

const GROUP_TITLE: Record<SuggestKind, string> = {
  account: "Accounts",
  asset: "Assets",
  block: "Blocks",
  tx: "Transactions",
  object: "Object ID",
}

/** Default group order when nothing matches exactly. */
const GROUP_ORDER: SuggestKind[] = ["block", "tx", "object", "account", "asset"]
/** Among groups that hold an exact hit, the core asset / symbol goes before an account of the same name. */
const EXACT_ORDER: SuggestKind[] = ["block", "tx", "object", "asset", "account"]

/** BitShares transaction ids are the first 20 bytes (ripemd160-sized) of the tx digest: 40 hex characters. */
export const TX_ID_LENGTH = 40
export const TX_PREFIX_MIN = 8
export const MSG_TX_NO_MATCH = "No recent transaction starts with this. Paste the full 40-character transaction ID."
export const MSG_TX_NEED_FULL = "Type at least 8 hex characters, or paste the full 40-character transaction ID."

export function isTxId(value: string) {
  return /^(0x)?[0-9a-fA-F]{40}$/.test(value) || /^(0x)?[0-9a-fA-F]{64}$/.test(value)
}

/** 8+ hex characters that are not a full id and not a plain number (that is a block height). */
export function txPrefixOf(value: string): string | null {
  const hex = value.replace(/^0x/i, "")
  if (!/^[0-9a-fA-F]+$/.test(hex) || /^\d+$/.test(hex)) return null
  if (hex.length < TX_PREFIX_MIN || hex.length >= TX_ID_LENGTH) return null
  return hex.toLowerCase()
}

function wants(filter: SearchFilter, kind: SuggestKind) {
  if (filter === "all") return true
  if (filter === "key") return kind === "account"
  return filter === kind
}

/** Grouped typeahead suggestions for the search box. Prefix lookups are capped to keep the list short. */
export async function suggestSearch(raw: string, filter: SearchFilter = "all"): Promise<SuggestResult> {
  const q = raw.trim()
  if (!q) return { groups: [] }
  const found = new Map<SuggestKind, SuggestItem[]>()
  const push = (kind: SuggestKind, items: SuggestItem[]) => {
    if (!items.length || !wants(filter, kind)) return
    found.set(kind, items)
  }
  let message: string | undefined

  if (/^\d+$/.test(q)) {
    const num = Number(q)
    if (Number.isSafeInteger(num) && num >= 0) {
      push("block", [{ kind: "block", label: "Block {n}", params: { n: num }, sub: `#${num}`, to: `/block/${num}`, exact: true }])
    }
  }
  if (isTxId(q)) {
    const id = q.replace(/^0x/i, "").toLowerCase()
    push("tx", [{ kind: "tx", label: id, to: `/tx/${id}`, exact: true }])
  }
  if (/^\d+\.\d+\.\d+$/.test(q)) {
    push("object", [{ kind: "object", label: q, to: routeForObject(q), exact: true }])
  }
  if (isAddress(q) && (filter === "all" || filter === "object")) {
    const rows = await lookupBalanceObjects(q).catch(() => [] as BalanceObject[])
    push("object", rows.slice(0, 8).map((row) => {
      const asset = peekAsset(row.balance.asset_id)
      return {
        kind: "object" as const,
        label: row.id,
        sub: `${formatRaw(row.balance.amount, asset?.precision ?? 5)} ${asset?.symbol ?? row.balance.asset_id}`,
        to: `/object/${row.id}`,
        exact: true,
      }
    }))
  }

  const lookups: Array<Promise<void>> = []
  const lower = q.toLowerCase()
  const upper = q.toUpperCase()
  const skipPrefix = isTxId(q) && filter === "all"
  if (!skipPrefix && (filter === "all" || filter === "account" || filter === "key")) {
    lookups.push((async () => {
      if (isPublicKey(q)) {
        const ids = await lookupKey(q)
        push("account", ids.slice(0, 8).map((id) => {
          const name = accountLabel(id)
          return { kind: "account", label: name, sub: name === id ? undefined : id, to: `/account/${name.startsWith("1.2.") ? id : name}` }
        }))
        return
      }
      if (/^\d+\.\d+\.\d+$/.test(q)) return
      const rows = await lookupAccountPrefix(q, 12)
      const seen = new Set<string>()
      const items: SuggestItem[] = []
      for (const row of knownAccountsMatching(q)) {
        if (seen.has(row.name)) continue
        seen.add(row.name)
        items.push({ kind: "account", label: row.name, sub: row.id, to: `/account/${row.name}`, exact: row.name === lower })
      }
      for (const [name, id] of rows) {
        if (!name.toLowerCase().startsWith(lower) || seen.has(name)) continue
        seen.add(name)
        items.push({ kind: "account", label: name, sub: id, to: `/account/${name}`, exact: name.toLowerCase() === lower })
      }
      push("account", items.sort(byExact).slice(0, 8))
    })())
  }
  if (!skipPrefix && (filter === "all" || filter === "asset") && !/^\d+$/.test(q) && !isTxId(q) && !/^\d+\.\d+\.\d+$/.test(q)) {
    lookups.push((async () => {
      const [rows, exactRows] = await Promise.all([
        lookupAssetPrefix(q, 8),
        db<Array<{ id: string; symbol: string } | null>>("lookup_asset_symbols", [[upper]]).catch(() => []),
      ])
      const seen = new Set<string>()
      const items: SuggestItem[] = []
      for (const asset of [...(exactRows ?? []), ...rows]) {
        if (!asset || seen.has(asset.id)) continue
        seen.add(asset.id)
        const symbol = peekAsset(asset.id)?.symbol ?? asset.symbol
        items.push({
          kind: "asset",
          label: symbol,
          sub: asset.id,
          to: `/asset/${encodeURIComponent(symbol)}`,
          exact: symbol.toUpperCase() === upper,
        })
      }
      push("asset", items.sort(byExact).slice(0, 8))
    })())
  }
  const txPrefix = filter === "all" || filter === "tx" ? txPrefixOf(q) : null
  if (txPrefix) {
    lookups.push((async () => {
      const ids = await searchTxIdPrefix(txPrefix).catch(() => [])
      push("tx", ids.map((id) => ({ kind: "tx" as const, label: id, to: `/tx/${id}` })))
    })())
  }
  if (lookups.length) await Promise.all(lookups)

  const groups: SuggestGroup[] = []
  const hasExact = (kind: SuggestKind) => Boolean(found.get(kind)?.some((item) => item.exact))
  const exactKinds = EXACT_ORDER.filter(hasExact)
  const restKinds = GROUP_ORDER.filter((kind) => !exactKinds.includes(kind))
  for (const kind of [...exactKinds, ...restKinds]) {
    const items = found.get(kind)
    if (items?.length) groups.push({ kind, title: GROUP_TITLE[kind], items })
  }

  if (!groups.length && (filter === "all" || filter === "tx")) {
    const hex = q.replace(/^0x/i, "")
    const hexy = /^[0-9a-fA-F]+$/.test(hex) && !/^\d+$/.test(hex)
    if (hexy && hex.length >= TX_PREFIX_MIN) message = MSG_TX_NO_MATCH
    else if (filter === "tx" && q) message = MSG_TX_NEED_FULL
  }
  return { groups, message }
}

function byExact(a: SuggestItem, b: SuggestItem) {
  return Number(Boolean(b.exact)) - Number(Boolean(a.exact))
}
