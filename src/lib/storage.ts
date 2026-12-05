import { getNode } from "./node.ts"
import { allOpIndexes, esSearch, monthIndexes } from "./es.ts"
import { networkHasEs } from "./network.ts"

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

/** Reads fc::raw values from a custom_operation payload. Throws on any malformed or truncated input. */
class RawReader {
  private pos = 0
  private readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  get done() {
    return this.pos >= this.bytes.length
  }
  byte(): number {
    if (this.pos >= this.bytes.length) throw new Error("truncated")
    return this.bytes[this.pos++]!
  }
  /** fc::unsigned_int: 7 bits per byte, high bit means more follow. */
  varint(): number {
    let value = 0
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte()
      value += (b & 0x7f) * 2 ** shift
      if (!(b & 0x80)) return value
    }
    throw new Error("varint too long")
  }
  string(): string {
    const length = this.varint()
    if (this.pos + length > this.bytes.length) throw new Error("truncated")
    const slice = this.bytes.subarray(this.pos, this.pos + length)
    this.pos += length
    return new TextDecoder("utf-8", { fatal: true }).decode(slice)
  }
}

export type StorageWrite = { catalog: string; remove: boolean; keys: { key: string; value: string | null }[] }

/**
 * Decodes custom_operation.data (hex) as the plugin's custom_plugin_operation:
 * variant tag 0 (account_storage_map), remove flag, catalog, then key/optional value pairs.
 * Returns null when the data is not that format, so it never changes any storage row.
 */
export function decodeStorageOp(hex: unknown): StorageWrite | null {
  if (typeof hex !== "string" || hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return null
  try {
    const bytes = new Uint8Array(hex.length / 2)
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    const reader = new RawReader(bytes)
    if (reader.varint() !== 0) return null
    const flag = reader.byte()
    if (flag > 1) return null
    const catalog = reader.string()
    const count = reader.varint()
    const keys: StorageWrite["keys"] = []
    for (let i = 0; i < count; i += 1) {
      const key = reader.string()
      const present = reader.byte()
      if (present > 1) return null
      let value: string | null = null
      if (present) {
        value = reader.string()
        JSON.parse(value) // the plugin stores values as JSON only
      }
      keys.push({ key, value })
    }
    if (!reader.done) return null
    return { catalog, remove: flag === 1, keys }
  } catch {
    return null
  }
}

const OPS_PAGE = 200
const OPS_MAX_PAGES = 100

const rowKey = (catalog: string, key: string) => `${catalog}\u0000${key}`

type StorageOpDoc = {
  operation_id_num?: number
  operation_history?: { op_object?: { payer?: string; data?: unknown } }
  block_data?: { trx_id?: string }
}

/**
 * The transaction that last wrote each current storage row, as `catalog\0key` -> txid.
 * Walks the account's custom operations (type 35) newest first. For a key, the first
 * operation seen decides: a write gives its txid; a delete means no current write is
 * known, so the key is left out. Only operations the account paid for count, because the
 * payer owns the storage. A row that never matches is simply absent from the map.
 */
export async function fetchLastWrites(accountId: string, rows: StorageRow[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  if (!rows.length || !networkHasEs()) return found
  const wanted = new Set(rows.map((row) => rowKey(row.catalog, row.key)))
  const settled = new Set<string>()
  let after: unknown[] | null = null
  for (let page = 0; page < OPS_MAX_PAGES && settled.size < wanted.size; page += 1) {
    const data: Awaited<ReturnType<typeof esSearch<StorageOpDoc>>> = await esSearch<StorageOpDoc>(allOpIndexes(), {
      size: OPS_PAGE,
      track_total_hits: false,
      sort: [{ operation_id_num: "desc" }],
      query: { bool: { filter: [{ term: { "account_history.account": accountId } }, { term: { operation_type: 35 } }] } },
      _source: ["operation_id_num", "operation_history.op_object.payer", "operation_history.op_object.data", "block_data.trx_id"],
      ...(after ? { search_after: after } : {}),
    })
    const hits = data.hits?.hits ?? []
    for (const hit of hits) {
      const doc = hit._source
      const op = doc?.operation_history?.op_object
      if (!op || op.payer !== accountId) continue
      const decoded = decodeStorageOp(op.data)
      if (!decoded) continue
      for (const { key } of decoded.keys) {
        const id = rowKey(decoded.catalog, key)
        if (!wanted.has(id) || settled.has(id)) continue
        settled.add(id)
        if (!decoded.remove && doc?.block_data?.trx_id) found.set(id, doc.block_data.trx_id)
      }
    }
    if (hits.length < OPS_PAGE) break
    after = hits[hits.length - 1]?.sort ?? null
    if (!after) break
  }
  return found
}

export const storageRowKey = rowKey

export type StorageCatalogStat = {
  catalog: string
  accounts: number
  writes: number
  lastWrite: string | null
}

export type StorageOverview = {
  catalogs: StorageCatalogStat[]
  recent: Array<{ time: string; account: string; catalog: string; remove: boolean; keys: number; trxId: string | null }>
  source: "es" | "none"
  note: string | null
}

/** Network-wide custom storage catalogs from recent custom (op 35) writes in Elasticsearch. */
export async function fetchStorageCatalogOverview(days = 90): Promise<StorageOverview> {
  if (!networkHasEs()) {
    return { catalogs: [], recent: [], source: "none", note: "This network has no public operation index." }
  }
  const end = new Date()
  const start = new Date(end.getTime() - days * 86400_000)
  const index = monthIndexes(start, end)
  type Doc = {
    operation_id_num?: number
    block_data?: { block_time?: string; trx_id?: string }
    account_history?: { account?: string }
    operation_history?: { fee_payer?: string; op_object?: { payer?: string; data?: unknown } }
  }
  const data = await esSearch<Doc>(index, {
    size: 500,
    sort: [{ "block_data.block_time": "desc" }],
    query: {
      bool: {
        filter: [
          { term: { operation_type: 35 } },
          { range: { "block_data.block_time": { gte: start.toISOString(), lte: end.toISOString() } } },
          {
            script: {
              script: {
                source:
                  "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
              },
            },
          },
        ],
      },
    },
    _source: ["operation_id_num", "block_data.block_time", "block_data.trx_id", "account_history.account", "operation_history.op_object"],
  })
  const byCatalog = new Map<string, { accounts: Set<string>; writes: number; lastWrite: string | null }>()
  const recent: StorageOverview["recent"] = []
  for (const hit of data.hits?.hits ?? []) {
    const doc = hit._source
    if (!doc) continue
    const decoded = decodeStorageOp(doc.operation_history?.op_object?.data)
    if (!decoded) continue
    const account = doc.account_history?.account ?? doc.operation_history?.op_object?.payer ?? ""
    const time = doc.block_data?.block_time ?? null
    const row = byCatalog.get(decoded.catalog) ?? { accounts: new Set<string>(), writes: 0, lastWrite: null as string | null }
    if (account) row.accounts.add(account)
    row.writes += 1
    if (time && (!row.lastWrite || time > row.lastWrite)) row.lastWrite = time
    byCatalog.set(decoded.catalog, row)
    if (recent.length < 40) {
      recent.push({
        time: time ?? "",
        account,
        catalog: decoded.catalog,
        remove: decoded.remove,
        keys: decoded.keys.length,
        trxId: doc.block_data?.trx_id ?? null,
      })
    }
  }
  const catalogs = [...byCatalog.entries()]
    .map(([catalog, row]) => ({
      catalog,
      accounts: row.accounts.size,
      writes: row.writes,
      lastWrite: row.lastWrite,
    }))
    .sort((a, b) => b.writes - a.writes || a.catalog.localeCompare(b.catalog))
  return {
    catalogs,
    recent,
    source: "es",
    note: catalogs.length
      ? `From the last ${days} days of custom operations (op 35) in Elasticsearch. Live plugin catalogs may include rows not written in this window.`
      : "No decodable account_storage_map custom operations in this window. The connected node may still serve per-account get_storage_info.",
  }
}
