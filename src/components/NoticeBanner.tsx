import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { fetchDynamic } from "../lib/chain.ts"
import { useI18n } from "../lib/i18n.tsx"
import {
  AUTO_LAG_ID,
  clearNoticeDismissal,
  DEFAULT_NOTICE,
  dismissNotice,
  fetchNoticeConfig,
  isHeadLagging,
  isNoticeDismissed,
  LAG_POLL_MS,
  NOTICE_POLL_MS,
  pickNoticeText,
  type NoticeConfig,
  type NoticeLevel,
} from "../lib/notice.ts"
import { cn } from "../lib/utils.ts"

const LEVEL_CLASS: Record<NoticeLevel, string> = {
  info: "bg-[#0784c3]",
  warning: "bg-amber-500",
  danger: "bg-red-600",
}

const AUTO_LAG_TEXT = "📢 Data may be delayed, block data may not be up to date"

type Banner = {
  id: string
  level: NoticeLevel
  text: string
  link?: string
}

function configuredBanner(config: NoticeConfig, lang: ReturnType<typeof useI18n>["lang"]): Banner | null {
  if (!config.enabled || isNoticeDismissed(config.id)) return null
  const text = pickNoticeText(config.text, lang)
  if (!text) return null
  return { id: config.id, level: config.level, text, link: config.link }
}

export function NoticeBanner() {
  const { t, lang } = useI18n()
  const [config, setConfig] = useState<NoticeConfig>(DEFAULT_NOTICE)
  const [lagging, setLagging] = useState(false)
  const [closed, setClosed] = useState(0)

  useEffect(() => {
    let stop = false
    const load = async () => {
      const next = await fetchNoticeConfig()
      if (!stop) setConfig(next)
    }
    void load()
    const timer = window.setInterval(() => void load(), NOTICE_POLL_MS)
    return () => {
      stop = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let stop = false
    const tick = async () => {
      try {
        const dgp = await fetchDynamic()
        if (stop) return
        const behind = isHeadLagging(dgp.time)
        setLagging(behind)
        if (!behind) clearNoticeDismissal(AUTO_LAG_ID)
      } catch {
        if (!stop) setLagging(false)
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), LAG_POLL_MS)
    return () => {
      stop = true
      window.clearInterval(timer)
    }
  }, [])

  const configured = closed >= 0 ? configuredBanner(config, lang) : null
  const auto: Banner | null =
    !configured && lagging && !isNoticeDismissed(AUTO_LAG_ID)
      ? { id: AUTO_LAG_ID, level: "warning", text: t(AUTO_LAG_TEXT) }
      : null
  const banner = configured ?? auto
  if (!banner) return null

  return (
    <div
      className={cn("relative text-white", LEVEL_CLASS[banner.level])}
      role="status"
      data-notice-id={banner.id}
      data-notice-level={banner.level}
    >
      <div className="relative mx-auto flex min-h-8 max-w-[1400px] items-center justify-center px-9 py-1.5 sm:px-10">
        {banner.link ? (
          <a
            href={banner.link}
            target="_blank"
            rel="noopener noreferrer"
            className="text-center text-xs leading-snug text-white underline-offset-2 hover:underline sm:text-[13px]"
          >
            {banner.text}
          </a>
        ) : (
          <p className="text-center text-xs leading-snug sm:text-[13px]">{banner.text}</p>
        )}
        <button
          type="button"
          className="absolute end-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-white/90 hover:bg-black/15 hover:text-white"
          aria-label={t("Dismiss notice")}
          onClick={() => {
            dismissNotice(banner.id)
            setClosed((n) => n + 1)
          }}
        >
          <X className="h-3.5 w-3.5" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  )
}
