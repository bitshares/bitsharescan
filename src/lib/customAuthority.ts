import { OPERATIONS } from "./ops.ts"
import { resolveAccounts, resolveAssets, accountLabel } from "./directory.ts"
import { allOpIndexes, esSearch } from "./es.ts"
import { networkHasEs } from "./network.ts"
import { db } from "./node.ts"

export type Authority = {
  weight_threshold?: number
  account_auths?: Array<[string, number]>
  key_auths?: Array<[string, number]>
  address_auths?: Array<[string, number]>
}

export type Restriction = {
  member_index: number
  restriction_type: number
  argument?: unknown
  extensions?: unknown
}

export type CustomAuthority = {
  id: string
  account: string
  enabled: boolean
  valid_from: string
  valid_to: string
  operation_type: number
  auth: Authority
  /** Live objects serialize restrictions as a map (counter → restriction) or as pairs. */
  restrictions: Record<string, Restriction> | Array<[number, Restriction]> | Restriction[]
  restriction_counter?: number
}

const FUNC = ["eq", "ne", "lt", "le", "gt", "ge", "in", "not_in", "has_all", "has_none", "attr", "logical_or", "variant_assert"] as const

/** Common operation member names by op type (FC_REFLECT field order). */
const MEMBERS: Record<number, string[]> = {
  0: ["fee", "from", "to", "amount", "memo", "extensions"],
  1: ["fee", "seller", "amount_to_sell", "min_to_receive", "expiration", "fill_or_kill", "extensions"],
  2: ["fee", "fee_paying_account", "order", "extensions"],
  3: ["fee", "funding_account", "delta_collateral", "delta_debt", "extensions"],
  5: ["fee", "registrar", "referrer", "referrer_percent", "name", "owner", "active", "options", "extensions"],
  6: ["fee", "account", "owner", "active", "new_options", "extensions"],
  19: ["fee", "publisher", "asset_id", "feed", "extensions"],
  39: ["fee", "from", "amount", "blinding_factor", "outputs"],
  49: ["fee", "from", "to", "amount", "preimage_hash", "preimage_size", "claim_period_seconds", "extensions"],
}

function newestCreatedId(type: number): Promise<number | null> {
  if (!networkHasEs()) return Promise.resolve(null)
  return esSearch<{ operation_history?: { operation_result?: string } }>(allOpIndexes(), {
    size: 1,
    sort: [{ "block_data.block_time": "desc" }],
    query: { term: { operation_type: type } },
    _source: ["operation_history.operation_result"],
  })
    .then((data) => {
      const raw = data.hits?.hits?.[0]?._source?.operation_history?.operation_result ?? ""
      const match = /"1\.\d+\.(\d+)"/.exec(raw)
      return match ? Number(match[1]) : null
    })
    .catch(() => null)
}

/** All live custom authorities (1.17.x). No list API; scan get_objects up to newest create result. */
export async function fetchAllCustomAuthorities(): Promise<CustomAuthority[]> {
  const newest = await newestCreatedId(54)
  const last = newest != null ? newest + 50 : 500
  const ids = Array.from({ length: last + 1 }, (_, index) => `1.17.${index}`)
  const out: CustomAuthority[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const rows = (await db<Array<CustomAuthority | null>>("get_objects", [ids.slice(i, i + 100)])) ?? []
    for (const row of rows) if (row?.id) out.push(row)
  }
  await resolveAccounts(out.map((row) => row.account))
  const authAccounts = out.flatMap((row) => (row.auth?.account_auths ?? []).map((pair) => pair[0]))
  await resolveAccounts(authAccounts)
  return out.sort((a, b) => Number(b.id.split(".")[2]) - Number(a.id.split(".")[2]))
}

export async function fetchAccountCustomAuthorities(accountId: string): Promise<CustomAuthority[]> {
  const all = await fetchAllCustomAuthorities()
  return all.filter((row) => row.account === accountId)
}

export function restrictionList(row: CustomAuthority): Restriction[] {
  const raw = row.restrictions
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw.map((item) => (Array.isArray(item) ? item[1] : item)).filter(Boolean) as Restriction[]
  }
  return Object.keys(raw)
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => (raw as Record<string, Restriction>)[key]!)
    .filter(Boolean)
}

export function opTypeLabel(type: number): string {
  return OPERATIONS[type]?.label ?? `Operation ${type}`
}

function memberName(opType: number, index: number): string {
  return MEMBERS[opType]?.[index] ?? `field ${index}`
}

function funcName(type: number): string {
  return FUNC[type] ?? `fn ${type}`
}

/** Pull the payload out of an FC static_variant `[tag, value]`. */
function variantValue(argument: unknown): unknown {
  if (Array.isArray(argument) && argument.length >= 2) return argument[1]
  return argument
}

function formatArg(value: unknown): string {
  const payload = variantValue(value)
  if (payload == null) return "—"
  if (typeof payload === "string") {
    if (payload.startsWith("1.2.")) return accountLabel(payload)
    if (payload.startsWith("1.3.")) {
      void resolveAssets([payload])
      return payload
    }
    return payload
  }
  if (typeof payload === "number" || typeof payload === "boolean") return String(payload)
  if (Array.isArray(payload)) {
    if (payload.every((item) => typeof item === "string" || typeof item === "number")) {
      return payload.map((item) => (typeof item === "string" && item.startsWith("1.2.") ? accountLabel(item) : String(item))).join(", ")
    }
    return JSON.stringify(payload)
  }
  if (typeof payload === "object") return JSON.stringify(payload)
  return String(payload)
}

/** One-line English description of a restriction for explorer UI (passed through t()). */
export function describeRestriction(opType: number, restriction: Restriction): string {
  const field = memberName(opType, Number(restriction.member_index ?? 0))
  const fn = funcName(Number(restriction.restriction_type ?? 0))
  const arg = formatArg(restriction.argument)
  if (fn === "attr") return `${field}: nested restrictions`
  if (fn === "logical_or") return `${field}: any of several restriction sets`
  if (fn === "in" || fn === "has_all") return `${field} ${fn} [${arg}]`
  if (fn === "not_in" || fn === "has_none") return `${field} ${fn} [${arg}]`
  return `${field} ${fn} ${arg}`
}

export function summarizeAuthority(row: CustomAuthority): string {
  const op = opTypeLabel(Number(row.operation_type))
  const list = restrictionList(row)
  if (!list.length) return `${op} · no argument restrictions`
  const parts = list.slice(0, 3).map((item) => describeRestriction(Number(row.operation_type), item))
  const more = list.length > 3 ? ` · +${list.length - 3} more` : ""
  return `${op} · ${parts.join("; ")}${more}`
}

export function isAuthorityActive(row: CustomAuthority, now = Date.now()): boolean {
  if (!row.enabled) return false
  const from = Date.parse(`${row.valid_from}Z`)
  const to = Date.parse(`${row.valid_to}Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return row.enabled
  return now >= from && now < to
}
