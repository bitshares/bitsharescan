import { QrCode, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { renderSVG } from "uqr"
import { useI18n } from "../lib/i18n.tsx"

export function AccountQr({ name, id }: { name: string; id: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  // Plain account name only, so a wallet can scan it and fill in the transfer recipient.
  const payload = name
  const svg = useMemo(() => renderSVG(payload, { whiteColor: "#ffffff", blackColor: "#000000", pixelSize: 8 }), [payload])

  useEffect(() => {
    if (!open) return
    function onDown(event: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  return (
    <div ref={boxRef} className="relative inline-flex">
      <button
        type="button"
        className="bx-tap inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-canvas hover:text-link"
        aria-expanded={open}
        aria-label={t("Show QR code")}
        onClick={() => setOpen((value) => !value)}
      >
        <QrCode className="h-4 w-4" />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t("Account QR code")}
          className="absolute end-0 top-full z-50 mt-2 w-56 max-w-[calc(100vw-1.5rem)] rounded-xl border border-line bg-card p-3 shadow-lg"
        >
          <div className="mb-2 flex items-start justify-between gap-2">
            <p className="text-sm font-medium text-ink">{t("Account QR code")}</p>
            <button type="button" className="rounded-md p-0.5 text-muted hover:bg-canvas hover:text-ink" aria-label={t("Close")} onClick={() => setOpen(false)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="rounded-lg bg-white p-2">
            <div className="aspect-square w-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
          <p className="mt-2 break-all text-sm font-medium text-ink">{name}</p>
          <p className="font-mono text-xs text-muted">{id}</p>
          <p className="mt-2 text-[11px] leading-snug text-muted">{t("Scan to get this account name. The code is made in your browser.")}</p>
        </div>
      ) : null}
    </div>
  )
}
