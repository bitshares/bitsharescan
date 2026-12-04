import { getNode } from "./node.ts"

/** One key/value row kept by the custom_operations plugin (object space 7.0.x). */
export type StorageRow = {
  id: string
  account: string
  catalog: string
  key: string
  value: unknown
}

export type StorageCatalog = { catalog: string; rows: StorageRow[] }

export type AccountStorage = {
  rows: StorageRow[]
  catalogs: StorageCatalog[]
  /** Values hidden because they looked like private keys or seeds. */
  redacted: number
}

const PAGE = 100
const MAX_PAGES = 50

/** WIF private keys, BitShares "P5…" brain-key passwords, and extended keys. */
const SECRET_VALUE = /^(?:5[HJK][1-9A-HJ-NP-Za-km-z]{49}|[KL][1-9A-HJ-NP-Za-km-z]{51}|P5[1-9A-HJ-NP-Za-km-z]{49,}|xprv[1-9A-HJ-NP-Za-km-z]{100,})$/
const SECRET_NAME = /(priv(ate)?[_-]?key|secret|seed|mnemonic|password|passphrase|brain[_-]?key|wif)/i
export const REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022"

function redact(value: unknown, name: string, counter: { n: number }): unknown {
  if (typeof value === "string") {
    if (SECRET_VALUE.test(value.trim()) || (SECRET_NAME.test(name) && value.length >= 16)) {
      counter.n += 1
      return REDACTED
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, name, counter))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = redact(item, key, counter)
    return out
  }
  return value
}

function objectNum(id: string): number {
  return Number(id.split(".")[2] ?? 0)
}

/**
 * Every storage row an account holds, via custom_operations.get_storage_info(account, catalog, key, limit, start_id).
 * Throws when the node does not run the custom_operations plugin.
 */
export async function fetchAccountStorage(accountId: string): Promise<AccountStorage> {
  const rows: StorageRow[] = []
  const seen = new Set<string>()
  let start: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = (await getNode().pluginCall("custom_operations", "get_storage_info", [accountId, null, null, PAGE, start])) as StorageRow[] | null
    const fresh = (batch ?? []).filter((row) => row && typeof row.id === "string" && !seen.has(row.id))
    for (const row of fresh) {
      seen.add(row.id)
      rows.push(row)
    }
    if (!fresh.length || (batch ?? []).length < PAGE) break
    start = `7.0.${objectNum(fresh[fresh.length - 1]!.id) + 1}`
  }
  const counter = { n: 0 }
  const clean = rows.map((row) => ({ ...row, value: redact(row.value, row.key, counter) }))
  const byCatalog = new Map<string, StorageRow[]>()
  for (const row of clean) {
    const list = byCatalog.get(row.catalog) ?? []
    list.push(row)
    byCatalog.set(row.catalog, list)
  }
  const catalogs = [...byCatalog.entries()]
    .map(([catalog, list]) => ({ catalog, rows: list.sort((a, b) => objectNum(a.id) - objectNum(b.id)) }))
    .sort((a, b) => a.catalog.localeCompare(b.catalog))
  return { rows: clean, catalogs, redacted: counter.n }
}

/** Values arrive as parsed JSON; a string that itself holds JSON is parsed once more for display. */
export function storageDisplayValue(value: unknown): { json: boolean; value: unknown } {
  if (typeof value === "string") {
    const text = value.trim()
    if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
      try {
        return { json: true, value: JSON.parse(text) }
      } catch {
        return { json: false, value }
      }
    }
    return { json: false, value }
  }
  return { json: value != null && typeof value === "object", value }
}
