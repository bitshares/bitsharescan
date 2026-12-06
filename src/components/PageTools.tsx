import { Check, Copy, Download, Link2, Share2 } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { copyText, downloadCsv, toCsv, type CsvRows } from "../lib/csv.ts"
import { useI18n } from "../lib/i18n.tsx"
import { cn } from "../lib/utils.ts"

const btn = "inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-card px-2.5 text-xs font-medium text-ink hover:border-link hover:text-link"

function useFlash(ms = 1500): [boolean, () => void] {
  const [on, setOn] = useState(false)
  return [on, () => { setOn(true); window.setTimeout(() => setOn(false), ms) }]
}

/** Copies the current page address, including the filters kept in the URL. On phones it opens the share sheet instead. */
export function CopyLinkButton({ className, iconOnly }: { className?: string; iconOnly?: boolean }) {
  const { t } = useI18n()
  const [done, flash] = useFlash()
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function" && window.matchMedia?.("(pointer: coarse)").matches
  return (
    <button
      type="button"
      className={cn(btn, iconOnly && "w-8 justify-center px-0", className)}
      aria-label={t("Copy link to this page")}
      title={t("Copy link to this page")}
      onClick={() => {
        const url = window.location.href
        if (canShare) {
          void navigator.share({ title: document.title, url }).catch(() => undefined)
          return
        }
        void copyText(url).then((ok) => { if (ok) flash() })
      }}
    >
      {done ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : canShare ? <Share2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Link2 className="h-3.5 w-3.5" aria-hidden="true" />}
      {iconOnly ? null : done ? t("Link copied") : canShare ? t("Share") : t("Copy link")}
    </button>
  )
}

/** Copy and download buttons for the table on screen. `rows` is built on click so it always matches what is shown. */
export function CsvButtons({ name, rows, className }: { name: string; rows: () => CsvRows; className?: string }) {
  const { t } = useI18n()
  const [copied, flash] = useFlash()
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <button
        type="button"
        className={btn}
        title={t("Copy this table as CSV")}
        onClick={() => void copyText(toCsv(rows())).then((ok) => { if (ok) flash() })}
      >
        {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        {copied ? t("Copied!") : t("Copy CSV")}
      </button>
      <button type="button" className={btn} title={t("Download this table as CSV")} onClick={() => downloadCsv(name, rows())}>
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        {t("Download CSV")}
      </button>
    </span>
  )
}

/** Header strip for data pages: link to share, optional CSV export, and a way into the full export tool. */
export function PageTools({ csv, className }: { csv?: { name: string; rows: () => CsvRows } | null; className?: string }) {
  const { t } = useI18n()
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <CopyLinkButton />
      {csv ? <CsvButtons name={csv.name} rows={csv.rows} /> : null}
      <Link to="/export" className={btn} title={t("Export account data")}>
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        {t("Export tool")}
      </Link>
    </div>
  )
}
