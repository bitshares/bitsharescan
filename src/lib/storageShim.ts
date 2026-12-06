/**
 * Keeps the app alive when the browser refuses web storage.
 *
 * Firefox throws on the very first touch of `localStorage` / `sessionStorage` when cookies or site data are
 * blocked ("Block all cookies", a per-site block, `dom.storage.enabled=false`), and `setItem` throws once the
 * quota is exhausted. Plenty of modules read or write storage at import time, so one uncaught exception there
 * used to leave a white page. This file must be the first import of the entry: if a store is unusable it swaps in
 * an in-memory Storage for the lifetime of the tab, and it makes `setItem` fall back to memory when the quota is full.
 */
function memoryStorage(): Storage {
  const data = new Map<string, string>()
  const store = {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => (data.has(String(key)) ? (data.get(String(key)) as string) : null),
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => void data.delete(String(key)),
    setItem: (key: string, value: string) => void data.set(String(key), String(value)),
  }
  return store as Storage
}

function install(name: "localStorage" | "sessionStorage") {
  if (typeof window === "undefined") return
  let real: Storage | null = null
  try {
    real = window[name]
    // Reading can succeed while writing throws (quota 0, some private modes), so probe a write as well.
    const probe = "__bitscan_probe__"
    real.setItem(probe, "1")
    real.removeItem(probe)
  } catch {
    // A quota that is merely full still lets reads work; keep the real store for reads in that case.
    if (real) {
      try {
        real.getItem("__bitscan_probe__")
      } catch {
        real = null
      }
    }
  }
  const memory = memoryStorage()
  const wrapper: Storage = {
    get length() {
      try {
        return real ? real.length : memory.length
      } catch {
        return memory.length
      }
    },
    clear() {
      memory.clear()
      try {
        real?.clear()
      } catch {
        /* ignore */
      }
    },
    getItem(key) {
      try {
        const value = real ? real.getItem(key) : null
        if (value !== null) return value
      } catch {
        /* fall through to memory */
      }
      return memory.getItem(key)
    },
    key(index) {
      try {
        return real ? real.key(index) : memory.key(index)
      } catch {
        return memory.key(index)
      }
    },
    removeItem(key) {
      memory.removeItem(key)
      try {
        real?.removeItem(key)
      } catch {
        /* ignore */
      }
    },
    setItem(key, value) {
      try {
        if (real) {
          real.setItem(key, value)
          memory.removeItem(key)
          return
        }
      } catch {
        /* quota full or blocked: keep it in memory for this tab */
      }
      memory.setItem(key, value)
    },
  }
  try {
    Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => wrapper })
  } catch {
    /* the property cannot be redefined in this browser; the app's own try/catch blocks still apply */
  }
}

install("localStorage")
install("sessionStorage")
