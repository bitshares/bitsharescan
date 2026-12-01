import { parseChainTime } from "./format.ts"
import type { Lang } from "./locale.ts"

/** How far behind the connected node's head-block time may be before the auto lag bar appears. */
export const HEAD_LAG_MS = 60_000

export const NOTICE_POLL_MS = 60_000
export const LAG_POLL_MS = 15_000

export const AUTO_LAG_ID = "auto-lag"

const DISMISS_KEY = "bitscan.notice.dismissed"

export type NoticeLevel = "info" | "warning" | "danger"

export type NoticeConfig = {
  enabled: boolean
  id: string
  level: NoticeLevel
  text: Record<string, string> | string
  link?: string
}

export const DEFAULT_NOTICE: NoticeConfig = {
  enabled: false,
  id: "maintenance",
  level: "info",
  text: {
    en: "📢 Maintenance in progress, block data may not be up to date",
    zh: "📢 维护中，区块数据可能不是最新",
    "zh-TW": "📢 維護中，區塊資料可能不是最新",
  },
}

export function noticeUrl(): string {
  const base = import.meta.env.BASE_URL || "./"
  return `${base}notice.json`
}

export function isHeadLagging(headTime: string | null | undefined, now = Date.now(), threshold = HEAD_LAG_MS): boolean {
  const ts = parseChainTime(headTime)
  if (!Number.isFinite(ts)) return false
  return now - ts > threshold
}

export function normalizeLevel(value: unknown): NoticeLevel {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : ""
  if (raw === "warning" || raw === "warn" || raw === "amber" || raw === "yellow") return "warning"
  if (raw === "danger" || raw === "error" || raw === "red" || raw === "critical") return "danger"
  return "info"
}

export function pickNoticeText(text: Record<string, string> | string | undefined, lang: Lang, fallback = ""): string {
  if (typeof text === "string") return text.trim()
  if (!text || typeof text !== "object") return fallback
  const short = lang.split("-")[0]
  const value = text[lang] ?? (short !== lang ? text[short] : undefined) ?? text.en
  if (typeof value === "string" && value.trim()) return value.trim()
  for (const item of Object.values(text)) {
    if (typeof item === "string" && item.trim()) return item.trim()
  }
  return fallback
}

export function parseNoticeConfig(raw: unknown): NoticeConfig | null {
  if (!raw || typeof raw !== "object") return null
  const src = raw as Record<string, unknown>
  const enabled = src.enabled === true
  const id = typeof src.id === "string" ? src.id.trim() : ""
  const text = src.text
  const hasText =
    typeof text === "string"
      ? text.trim().length > 0
      : Boolean(text && typeof text === "object" && pickNoticeText(text as Record<string, string>, "en"))
  if (!id || !hasText) return enabled ? null : { ...DEFAULT_NOTICE, enabled: false, id: id || DEFAULT_NOTICE.id }
  const link = typeof src.link === "string" ? src.link.trim() : ""
  return {
    enabled,
    id,
    level: normalizeLevel(src.level),
    text: typeof text === "string" ? text : (text as Record<string, string>),
    link: link || undefined,
  }
}

export async function fetchNoticeConfig(): Promise<NoticeConfig> {
  try {
    const res = await fetch(noticeUrl(), { cache: "no-store" })
    if (!res.ok) return DEFAULT_NOTICE
    const parsed = parseNoticeConfig(await res.json())
    return parsed ?? DEFAULT_NOTICE
  } catch {
    return DEFAULT_NOTICE
  }
}

function readDismissed(): string[] {
  try {
    const raw = localStorage.getItem(DISMISS_KEY)
    if (!raw) return []
    const value = JSON.parse(raw)
    if (Array.isArray(value)) return value.filter((id): id is string => typeof id === "string" && id.length > 0)
    if (typeof value === "string" && value) return [value]
    return []
  } catch {
    return []
  }
}

function writeDismissed(ids: string[]) {
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(ids))
  } catch {
    /* private mode */
  }
}

export function isNoticeDismissed(id: string): boolean {
  if (!id) return false
  return readDismissed().includes(id)
}

export function dismissNotice(id: string) {
  if (!id) return
  const ids = readDismissed()
  if (!ids.includes(id)) writeDismissed([...ids, id])
}

/** Forget a dismissal so a later episode (for example a new lag) can show again. */
export function clearNoticeDismissal(id: string) {
  if (!id) return
  const ids = readDismissed().filter((item) => item !== id)
  writeDismissed(ids)
}
