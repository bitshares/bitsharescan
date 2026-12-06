import { ChevronDown } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useI18n } from "../../lib/i18n.tsx"
import { cn } from "../../lib/utils.ts"
import { TabsList, TabsTrigger } from "./tabs.tsx"

export type StickyTabItem = { value: string; label: string }

const PILL =
  "rounded-lg border-0 px-3 py-1.5 text-sm font-medium text-muted hover:bg-line/50 hover:text-ink data-[state=active]:bg-link data-[state=active]:text-white data-[state=active]:hover:bg-link"

/**
 * Tab bar for object pages. It sits right under the page title, stays pinned below the site header, never wraps (the
 * common tabs scroll sideways) and keeps the rest behind a "More" menu. Must be rendered inside a Radix <Tabs> root.
 */
export function StickyTabBar({
  items,
  primary,
  value,
  onValueChange,
  label,
}: {
  items: StickyTabItem[]
  /** Values that stay in the scrolling row; everything else goes under "More". */
  primary: string[]
  value: string
  onValueChange: (value: string) => void
  label?: string
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const main = items.filter((item) => primary.includes(item.value))
  const more = items.filter((item) => !primary.includes(item.value))
  const activeMore = more.find((item) => item.value === value)

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  // Keep the active tab in view when the row is scrolled sideways (deep links, "More" picks).
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-state="active"]')
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [value])

  return (
    <div
      ref={rootRef}
      className="bx-tabbar sticky z-20 -mx-3 mb-3 border-b border-line bg-card/95 px-3 backdrop-blur"
      style={{ top: "var(--bx-header-h, 0px)" }}
    >
      <div className="flex items-center gap-1">
        <TabsList ref={listRef} aria-label={label} className="bx-noscrollbar min-w-0 flex-1 flex-nowrap gap-1 overflow-x-auto border-b-0 py-2">
          {main.map((item) => (
            <TabsTrigger key={item.value} value={item.value} className={PILL}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {more.length ? (
          <div className="relative shrink-0">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className={cn(
                "inline-flex min-h-9 max-w-[10rem] items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium",
                activeMore ? "bg-link text-white" : "text-muted hover:bg-line/50 hover:text-ink",
              )}
            >
              <span className="truncate">{activeMore ? activeMore.label : t("More tabs")}</span>
              <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
            </button>
            {open ? (
              <div role="menu" className="absolute end-0 top-full z-30 mt-1 max-h-[60vh] min-w-44 overflow-y-auto rounded-lg border border-line bg-card py-1 shadow-lg">
                {more.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={item.value === value}
                    onClick={() => {
                      onValueChange(item.value)
                      setOpen(false)
                    }}
                    className={cn(
                      "block min-h-10 w-full whitespace-nowrap px-3 py-2 text-start text-sm",
                      item.value === value ? "bg-tint font-medium text-link" : "text-ink hover:bg-canvas",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * On phones the info cards above the tab content start collapsed behind one tap so the history is not pushed off the
 * first screen. From the lg breakpoint on they are always visible.
 */
export function MobileCollapse({ title, summary, children, className }: { title: string; summary?: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="mb-3 flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-line bg-card px-4 py-2 text-start text-sm font-semibold text-ink lg:hidden"
      >
        <span className="min-w-0 truncate">
          {title}
          {summary ? <span className="ms-2 font-normal text-muted">{summary}</span> : null}
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      <div className={open ? "block" : "hidden lg:block"}>{children}</div>
    </div>
  )
}
