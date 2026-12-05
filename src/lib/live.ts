import { parseChainJson } from "./json.ts"
import { getNode } from "./node.ts"
import { networkInfo } from "./network.ts"

export type LiveStatus = "connecting" | "live" | "unsupported" | "closed"

/** Block number encoded in the first 4 bytes of a BitShares block id. */
export function blockNumFromId(blockId: string): number | null {
  if (typeof blockId !== "string" || blockId.length < 8) return null
  const num = Number.parseInt(blockId.slice(0, 8), 16)
  return Number.isFinite(num) && num > 0 ? num : null
}

type OpenOptions = {
  onStatus: (status: LiveStatus, detail?: string) => void
  /** After login, run subscriptions. Throw to mark unsupported. */
  subscribe: (call: (api: number | string, method: string, params: unknown[]) => Promise<unknown>, dbApi: number) => Promise<void>
  /** Handle a notice for our callback ids. */
  onNotice: (callbackId: number, payload: unknown) => void
  callbackIds: number[]
  /** Reconnect delay after a drop (ms). 0 = do not reconnect. */
  reconnectMs?: number
  /** Extra cleanup (timers) when the watcher stops. */
  onStop?: () => void
}

/**
 * Own WebSocket for push subscriptions (same pattern as pending.ts). The shared NodeClient
 * ignores notices, so live feeds keep a dedicated socket with reconnect + cleanup.
 */
function openLiveSocket(options: OpenOptions): () => void {
  let closed = false
  let ws: WebSocket | null = null
  let nextId = 1
  let reconnectTimer = 0
  const pending = new Map<number, (msg: { result?: unknown; error?: { message?: string } }) => void>()
  const reconnectMs = options.reconnectMs ?? 4000

  const call = (api: number | string, method: string, params: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(new Error("WebSocket is not open"))
      const id = nextId++
      pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message || "RPC error")) : resolve(msg.result)))
      ws.send(JSON.stringify({ id, jsonrpc: "2.0", method: "call", params: [api, method, params] }))
    })

  const open = () => {
    if (closed) return
    options.onStatus("connecting")
    let url = ""
    try {
      url = getNode().url
    } catch {
      url = ""
    }
    if (!url) {
      options.onStatus("unsupported", "No WebSocket node is configured.")
      return
    }
    ws = new WebSocket(url)
    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return
      let msg: { id?: number; method?: string; params?: unknown[]; result?: unknown; error?: { message?: string } }
      try {
        msg = parseChainJson(event.data) as typeof msg
      } catch {
        return
      }
      if (msg.id != null) {
        const done = pending.get(msg.id)
        pending.delete(msg.id)
        done?.(msg)
        return
      }
      if (msg.method === "notice" && Array.isArray(msg.params)) {
        const callbackId = msg.params[0]
        if (typeof callbackId === "number" && options.callbackIds.includes(callbackId)) {
          options.onNotice(callbackId, msg.params[1])
        }
      }
    }
    ws.onclose = () => {
      if (closed) {
        options.onStatus("closed")
        return
      }
      options.onStatus("closed")
      if (reconnectMs > 0) reconnectTimer = window.setTimeout(open, reconnectMs)
    }
    ws.onopen = async () => {
      try {
        await call(1, "login", ["", ""])
        const dbApiRaw = await call(1, "database", [])
        const dbApi = typeof dbApiRaw === "number" ? dbApiRaw : 0
        const chainId = await call(dbApi, "get_chain_id", [])
        const expected = networkInfo().chainId
        if (expected && chainId !== expected) throw new Error("Node is on a different chain")
        await options.subscribe(call, dbApi)
        if (!closed) options.onStatus("live")
      } catch (error) {
        if (closed) return
        options.onStatus("unsupported", error instanceof Error ? error.message : String(error))
        // Do not auto-reconnect an unsupported callback; the page keeps its poll fallback.
        closed = true
        ws?.close()
      }
    }
  }

  open()
  return () => {
    closed = true
    window.clearTimeout(reconnectTimer)
    pending.clear()
    options.onStop?.()
    ws?.close()
    ws = null
  }
}

const BLOCK_CALLBACK = 210

/**
 * Push when a block is applied. Payload is the block id; number is in the first 4 bytes.
 * Falls back to the caller keeping its own poll if this socket is unsupported.
 */
export function watchBlocks(handlers: {
  onBlock: (info: { id: string; num: number }) => void
  onStatus: (status: LiveStatus, detail?: string) => void
}): () => void {
  let lastNum = 0
  return openLiveSocket({
    onStatus: handlers.onStatus,
    callbackIds: [BLOCK_CALLBACK],
    subscribe: async (call, dbApi) => {
      await call(dbApi, "set_block_applied_callback", [BLOCK_CALLBACK])
    },
    onNotice: (_id, payload) => {
      const list = Array.isArray(payload) ? payload : [payload]
      for (const item of list) {
        if (typeof item !== "string") continue
        const num = blockNumFromId(item)
        if (num == null || num <= lastNum) continue
        lastNum = num
        handlers.onBlock({ id: item, num })
      }
    },
  })
}

const MARKET_CALLBACK = 211

/**
 * Push when the order book for a market changes (new/filled/cancelled orders).
 * Callers should throttle and re-fetch the book/trades; notices only carry object ids.
 */
export function watchMarket(
  baseId: string,
  quoteId: string,
  handlers: {
    onChange: () => void
    onStatus: (status: LiveStatus, detail?: string) => void
  },
): () => void {
  if (!baseId || !quoteId) {
    handlers.onStatus("unsupported", "Missing market assets")
    return () => undefined
  }
  let throttle = 0
  return openLiveSocket({
    onStatus: handlers.onStatus,
    callbackIds: [MARKET_CALLBACK],
    subscribe: async (call, dbApi) => {
      await call(dbApi, "subscribe_to_market", [MARKET_CALLBACK, baseId, quoteId])
    },
    onNotice: () => {
      if (throttle) return
      throttle = window.setTimeout(() => {
        throttle = 0
        handlers.onChange()
      }, 400)
    },
    onStop: () => {
      window.clearTimeout(throttle)
      throttle = 0
    },
  })
}
