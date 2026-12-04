/** Pure helpers that compare two versions of an on-chain options object. No browser or network dependencies. */

export type FlatValue = string | number | boolean | null
export type DiffKind = "changed" | "added" | "removed"
export type FlatDiff = { path: string; kind: DiffKind; before?: FlatValue; after?: FlatValue }

/** Flatten nested objects to dotted paths. Arrays are kept whole (as JSON) unless `arrayAsSet` lists the path. */
export function flatten(value: unknown, prefix = "", out: Map<string, FlatValue> = new Map(), keepArrays = true): Map<string, FlatValue> {
  if (value == null) {
    if (prefix) out.set(prefix, null)
    return out
  }
  if (Array.isArray(value)) {
    if (keepArrays) {
      out.set(prefix, JSON.stringify(value))
      return out
    }
    value.forEach((item, index) => flatten(item, prefix ? `${prefix}.${index}` : String(index), out, keepArrays))
    return out
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
    if (!entries.length && prefix) return out
    for (const [key, inner] of entries) flatten(inner, prefix ? `${prefix}.${key}` : key, out, keepArrays)
    return out
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out.set(prefix, value)
  return out
}

function same(a: FlatValue | undefined, b: FlatValue | undefined): boolean {
  if (a === b) return true
  if (a == null || b == null) return false
  // Big amounts arrive as strings in one op and numbers in another.
  return String(a) === String(b)
}

/** Every path that differs between two flattened maps, in the order of `after` then the removed ones. */
export function diffMaps(before: Map<string, FlatValue> | null, after: Map<string, FlatValue>): FlatDiff[] {
  const rows: FlatDiff[] = []
  if (!before) {
    for (const [path, value] of after) rows.push({ path, kind: "added", after: value })
    return rows
  }
  for (const [path, value] of after) {
    if (!before.has(path)) rows.push({ path, kind: "added", after: value })
    else if (!same(before.get(path), value)) rows.push({ path, kind: "changed", before: before.get(path), after: value })
  }
  for (const [path, value] of before) {
    if (!after.has(path)) rows.push({ path, kind: "removed", before: value })
  }
  return rows
}

/** Chain parameters (committee_member_update_global_parameters new_parameters) as flat paths; fees become `fee.<op>.<field>`. */
export function flattenChainParameters(params: unknown): Map<string, FlatValue> {
  const out = new Map<string, FlatValue>()
  if (!params || typeof params !== "object") return out
  const record = params as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (key === "current_fees") continue
    flatten(value, key, out)
  }
  const fees = record.current_fees as { parameters?: Array<[number, Record<string, unknown>]>; scale?: number } | undefined
  if (fees) {
    if (fees.scale != null) out.set("fee_scale", fees.scale)
    for (const entry of fees.parameters ?? []) {
      const [op, fields] = entry ?? []
      if (typeof op !== "number") continue
      const names = Object.entries(fields ?? {})
      // An empty fee struct still means the operation has a fee entry (all defaults).
      if (!names.length) out.set(`fee.${op}`, "{}")
      for (const [field, amount] of names) {
        if (typeof amount === "number" || typeof amount === "string") out.set(`fee.${op}.${field}`, amount)
        else out.set(`fee.${op}.${field}`, JSON.stringify(amount))
      }
    }
  }
  return out
}

export type SetDiff = { added: string[]; removed: string[] }

export function diffSets(before: readonly string[] | null | undefined, after: readonly string[] | null | undefined): SetDiff {
  const a = new Set(before ?? [])
  const b = new Set(after ?? [])
  return { added: [...b].filter((x) => !a.has(x)), removed: [...a].filter((x) => !b.has(x)) }
}

export type AuthorityLike = { weight_threshold?: number; account_auths?: Array<[string, number]>; key_auths?: Array<[string, number]>; address_auths?: Array<[string, number]> }

export type AuthorityDiff = {
  threshold?: { before?: number; after?: number }
  added: Array<{ kind: "account" | "key" | "address"; id: string; weight: number }>
  removed: Array<{ kind: "account" | "key" | "address"; id: string; weight: number }>
  reweighted: Array<{ kind: "account" | "key" | "address"; id: string; before: number; after: number }>
}

function authEntries(auth: AuthorityLike | null | undefined): Map<string, { kind: "account" | "key" | "address"; id: string; weight: number }> {
  const map = new Map<string, { kind: "account" | "key" | "address"; id: string; weight: number }>()
  for (const [id, weight] of auth?.account_auths ?? []) map.set(`a:${id}`, { kind: "account", id, weight })
  for (const [id, weight] of auth?.key_auths ?? []) map.set(`k:${id}`, { kind: "key", id, weight })
  for (const [id, weight] of auth?.address_auths ?? []) map.set(`d:${id}`, { kind: "address", id, weight })
  return map
}

/** Differences between two authorities, or null when they are identical. */
export function diffAuthority(before: AuthorityLike | null | undefined, after: AuthorityLike): AuthorityDiff | null {
  const a = authEntries(before)
  const b = authEntries(after)
  const out: AuthorityDiff = { added: [], removed: [], reweighted: [] }
  for (const [key, entry] of b) {
    const prev = a.get(key)
    if (!prev) out.added.push(entry)
    else if (prev.weight !== entry.weight) out.reweighted.push({ kind: entry.kind, id: entry.id, before: prev.weight, after: entry.weight })
  }
  for (const [key, entry] of a) if (!b.has(key)) out.removed.push(entry)
  if ((before?.weight_threshold ?? null) !== (after.weight_threshold ?? null)) out.threshold = { before: before?.weight_threshold, after: after.weight_threshold }
  return out.added.length || out.removed.length || out.reweighted.length || out.threshold ? out : null
}
