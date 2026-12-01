export type WatchKind = "account" | "asset" | "tx"

export type WatchItem = {
  kind: WatchKind
  id: string
  label: string
  addedAt: number
}

export type NoteItem = {
  kind: WatchKind
  id: string
  text: string
  updatedAt: number
}

export type WatchStore = {
  version: 1
  watchlist: WatchItem[]
  notes: NoteItem[]
}

export const WATCH_STORAGE_KEY = "bitscan.watchlist"

const EMPTY: WatchStore = { version: 1, watchlist: [], notes: [] }

let cache: WatchStore | null = null
const listeners = new Set<() => void>()

function normalizeId(kind: WatchKind, id: string) {
  const raw = id.trim()
  if (kind === "tx") return raw.replace(/^0x/i, "").toLowerCase()
  if (kind === "asset") return raw
  return raw
}

function clone(store: WatchStore): WatchStore {
  return {
    version: 1,
    watchlist: store.watchlist.map((item) => ({ ...item })),
    notes: store.notes.map((item) => ({ ...item })),
  }
}

function readStore(): WatchStore {
  if (cache) return cache
  try {
    const raw = localStorage.getItem(WATCH_STORAGE_KEY)
    if (!raw) {
      cache = clone(EMPTY)
      return cache
    }
    const parsed = parseStore(JSON.parse(raw))
    cache = parsed ?? clone(EMPTY)
    return cache
  } catch {
    cache = clone(EMPTY)
    return cache
  }
}

function writeStore(next: WatchStore) {
  cache = clone(next)
  try {
    localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(cache))
  } catch {
    /* private mode or quota */
  }
  for (const fn of listeners) fn()
}

export function parseStore(raw: unknown): WatchStore | null {
  if (!raw || typeof raw !== "object") return null
  const src = raw as Record<string, unknown>
  const watchlistIn = Array.isArray(src.watchlist) ? src.watchlist : Array.isArray(src.items) ? src.items : []
  const notesIn = Array.isArray(src.notes) ? src.notes : []
  const watchlist: WatchItem[] = []
  const seen = new Set<string>()
  for (const row of watchlistIn) {
    if (!row || typeof row !== "object") continue
    const item = row as Record<string, unknown>
    const kind = item.kind
    const id = typeof item.id === "string" ? item.id.trim() : ""
    if (kind !== "account" && kind !== "asset" && kind !== "tx") continue
    if (!id) continue
    const key = `${kind}:${normalizeId(kind, id)}`
    if (seen.has(key)) continue
    seen.add(key)
    watchlist.push({
      kind,
      id: normalizeId(kind, id),
      label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : normalizeId(kind, id),
      addedAt: typeof item.addedAt === "number" && Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
    })
  }
  const notes: NoteItem[] = []
  const noteSeen = new Set<string>()
  for (const row of notesIn) {
    if (!row || typeof row !== "object") continue
    const item = row as Record<string, unknown>
    const kind = item.kind
    const id = typeof item.id === "string" ? item.id.trim() : ""
    const text = typeof item.text === "string" ? item.text : ""
    if (kind !== "account" && kind !== "asset" && kind !== "tx") continue
    if (!id || !text.trim()) continue
    const key = `${kind}:${normalizeId(kind, id)}`
    if (noteSeen.has(key)) continue
    noteSeen.add(key)
    notes.push({
      kind,
      id: normalizeId(kind, id),
      text: text.slice(0, 2000),
      updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
    })
  }
  return { version: 1, watchlist, notes }
}

export function subscribeWatchlist(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getWatchStore(): WatchStore {
  return readStore()
}

export function isWatched(kind: WatchKind, id: string): boolean {
  const key = normalizeId(kind, id)
  return readStore().watchlist.some((item) => item.kind === kind && item.id === key)
}

export function getNote(kind: WatchKind, id: string): NoteItem | null {
  const key = normalizeId(kind, id)
  return readStore().notes.find((item) => item.kind === kind && item.id === key) ?? null
}

export function toggleWatch(kind: WatchKind, id: string, label?: string) {
  const key = normalizeId(kind, id)
  const store = clone(readStore())
  const index = store.watchlist.findIndex((item) => item.kind === kind && item.id === key)
  if (index >= 0) store.watchlist.splice(index, 1)
  else {
    store.watchlist.unshift({
      kind,
      id: key,
      label: (label ?? key).trim() || key,
      addedAt: Date.now(),
    })
  }
  writeStore(store)
}

export function removeWatch(kind: WatchKind, id: string) {
  const key = normalizeId(kind, id)
  const store = clone(readStore())
  store.watchlist = store.watchlist.filter((item) => !(item.kind === kind && item.id === key))
  writeStore(store)
}

export function setNote(kind: WatchKind, id: string, text: string) {
  const key = normalizeId(kind, id)
  const store = clone(readStore())
  const trimmed = text.slice(0, 2000)
  const index = store.notes.findIndex((item) => item.kind === kind && item.id === key)
  if (!trimmed.trim()) {
    if (index >= 0) store.notes.splice(index, 1)
  } else if (index >= 0) {
    store.notes[index] = { kind, id: key, text: trimmed, updatedAt: Date.now() }
  } else {
    store.notes.unshift({ kind, id: key, text: trimmed, updatedAt: Date.now() })
  }
  writeStore(store)
}

export function removeNote(kind: WatchKind, id: string) {
  setNote(kind, id, "")
}

/** Merge imported data into the current store. Imported items win on conflict. */
export function mergeStore(incoming: WatchStore) {
  const store = clone(readStore())
  const watchMap = new Map(store.watchlist.map((item) => [`${item.kind}:${item.id}`, item]))
  for (const item of incoming.watchlist) watchMap.set(`${item.kind}:${item.id}`, item)
  const noteMap = new Map(store.notes.map((item) => [`${item.kind}:${item.id}`, item]))
  for (const item of incoming.notes) noteMap.set(`${item.kind}:${item.id}`, item)
  writeStore({
    version: 1,
    watchlist: [...watchMap.values()].sort((a, b) => b.addedAt - a.addedAt),
    notes: [...noteMap.values()].sort((a, b) => b.updatedAt - a.updatedAt),
  })
}

export function exportStore(): WatchStore {
  return clone(readStore())
}

export function watchPath(item: { kind: WatchKind; id: string }): string {
  if (item.kind === "account") return `/account/${encodeURIComponent(item.id)}`
  if (item.kind === "asset") return `/asset/${encodeURIComponent(item.id)}`
  return `/tx/${encodeURIComponent(item.id)}`
}
