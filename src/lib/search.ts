import { lookupAccountPrefix, lookupAssetPrefix, lookupKey } from "./chain.ts"
import { knownAccountsMatching } from "./labels.ts"
import { accountLabel, peekAsset, resolveAccounts } from "./directory.ts"
import { addressPrefix } from "./network.ts"
import { db } from "./node.ts"
import { routeForObject } from "./utils.ts"

function isPublicKey(value: string) {
  return value.startsWith(addressPrefix()) && value.length >= addressPrefix().length + 40
}

export async function quickRoute(raw: string): Promise<string | null> {
  const q = raw.trim()
  if (!q) return null
  if (/^\d+$/.test(q)) return `/block/${Number(q)}`
  if (/^(0x)?[0-9a-fA-F]{40}$/.test(q)) return `/tx/${q.replace(/^0x/i, "").toLowerCase()}`
  if (/^\d+\.\d+\.\d+$/.test(q)) return routeForObject(q)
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
  const [accounts, assets, keys] = await Promise.all([
    q ? lookupAccountPrefix(q, 12) : Promise.resolve([]),
    q ? lookupAssetPrefix(q, 12) : Promise.resolve([]),
    isPublicKey(q) ? lookupKey(q) : Promise.resolve([]),
  ])
  await resolveAccounts(accounts.map((row) => row[1]))
  return {
    accounts: accounts.filter(([name]) => name.startsWith(q.toLowerCase())),
    assets: assets.filter((asset) => peekAsset(asset.id)?.symbol),
    keys,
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
}

export type SuggestGroup = {
  kind: SuggestKind
  title: string
  items: SuggestItem[]
}

const GROUP_TITLE: Record<SuggestKind, string> = {
  account: "Accounts",
  asset: "Assets",
  block: "Blocks",
  tx: "Transactions",
  object: "Object ID",
}

export function isTxId(value: string) {
  return /^(0x)?[0-9a-fA-F]{40}$/.test(value) || /^(0x)?[0-9a-fA-F]{64}$/.test(value)
}

function wants(filter: SearchFilter, kind: SuggestKind) {
  if (filter === "all") return true
  if (filter === "key") return kind === "account"
  return filter === kind
}

/** Grouped typeahead suggestions for the search box. Prefix lookups are capped to keep the list short. */
export async function suggestSearch(raw: string, filter: SearchFilter = "all"): Promise<SuggestGroup[]> {
  const q = raw.trim()
  if (!q) return []
  const groups: SuggestGroup[] = []
  const push = (kind: SuggestKind, items: SuggestItem[]) => {
    if (!items.length || !wants(filter, kind)) return
    groups.push({ kind, title: GROUP_TITLE[kind], items })
  }

  if (/^\d+$/.test(q)) {
    const num = Number(q)
    if (Number.isSafeInteger(num) && num >= 0) {
      push("block", [{ kind: "block", label: "Block {n}", params: { n: num }, sub: `#${num}`, to: `/block/${num}` }])
    }
  }
  if (isTxId(q)) {
    const id = q.replace(/^0x/i, "").toLowerCase()
    push("tx", [{ kind: "tx", label: id, to: `/tx/${id}` }])
  }
  if (/^\d+\.\d+\.\d+$/.test(q)) {
    push("object", [{ kind: "object", label: q, to: routeForObject(q) }])
  }

  const lookups: Array<Promise<void>> = []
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
      const [rows] = await Promise.all([lookupAccountPrefix(q, 12)])
      const seen = new Set<string>()
      const items: SuggestItem[] = []
      for (const row of knownAccountsMatching(q)) {
        if (seen.has(row.name)) continue
        seen.add(row.name)
        items.push({ kind: "account", label: row.name, sub: row.id, to: `/account/${row.name}` })
      }
      for (const [name, id] of rows) {
        if (!name.toLowerCase().startsWith(q.toLowerCase()) || seen.has(name)) continue
        seen.add(name)
        items.push({ kind: "account", label: name, sub: id, to: `/account/${name}` })
      }
      push("account", items.slice(0, 8))
    })())
  }
  if (!skipPrefix && (filter === "all" || filter === "asset") && !/^\d+$/.test(q) && !isTxId(q) && !/^\d+\.\d+\.\d+$/.test(q)) {
    lookups.push((async () => {
      const rows = await lookupAssetPrefix(q, 8)
      const items = rows.slice(0, 8).map((asset) => ({
        kind: "asset" as const,
        label: peekAsset(asset.id)?.symbol ?? asset.symbol,
        sub: asset.id,
        to: `/asset/${encodeURIComponent(peekAsset(asset.id)?.symbol ?? asset.symbol)}`,
      }))
      push("asset", items)
    })())
  }
  if (lookups.length) await Promise.all(lookups)
  return groups
}
