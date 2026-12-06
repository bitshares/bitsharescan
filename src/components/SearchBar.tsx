import { ChevronDown, Search } from "lucide-react"
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useI18n } from "../lib/i18n.tsx"
import { MSG_TX_NEED_FULL, quickRouteCached, suggestSearch, warmSearch, type SearchFilter, type SuggestGroup, type SuggestItem } from "../lib/search.ts"
import { AccountTags } from "./AccountTags.tsx"
import { cleanError, cn, routeForObject } from "../lib/utils.ts"

export type { SearchFilter }

const FILTERS: { id: SearchFilter; label: string }[] = [
  { id: "all", label: "All Filters" },
  { id: "account", label: "Accounts" },
  { id: "asset", label: "Assets" },
  { id: "block", label: "Blocks" },
  { id: "tx", label: "Transactions" },
  { id: "object", label: "Object ID" },
  { id: "key", label: "Public key" },
]

const DEBOUNCE_MS = 250

export function SearchBar({ size = "md", autoFocus = false, id }: { size?: "md" | "lg"; autoFocus?: boolean; id?: string }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const listId = useId()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<SearchFilter>("all")
  const [filterOpen, setFilterOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [groups, setGroups] = useState<SuggestGroup[]>([])
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [loadingSuggest, setLoadingSuggest] = useState(false)
  const [suggestMessage, setSuggestMessage] = useState<string | null>(null)
  const [active, setActive] = useState(-1)
  const menuRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const requestRef = useRef(0)
  const tall = size === "lg"
  const flat = groups.flatMap((group) => group.items)
  const showSuggest = suggestOpen && (loadingSuggest || groups.length > 0 || query.trim().length > 0)

  useEffect(() => {
    if (!filterOpen) return
    function onDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setFilterOpen(false)
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setFilterOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [filterOpen])

  // A route change (link, address bar, back button) closes any open dropdown.
  useEffect(() => {
    setSuggestOpen(false)
    setFilterOpen(false)
  }, [location.key, location.pathname])

  // Open the node connection once, so the first Enter does not wait for the handshake.
  useEffect(() => {
    warmSearch()
  }, [])

  // Start resolving an exact account or asset name while the user is still typing; Enter then reuses the answer.
  useEffect(() => {
    const q = query.trim()
    if (filter !== "all" || q.length < 2 || !/^[A-Za-z0-9._-]+$/.test(q)) return
    const handle = window.setTimeout(() => void quickRouteCached(q), 120)
    return () => window.clearTimeout(handle)
  }, [query, filter])

  useEffect(() => {
    const q = query.trim()
    // Whatever is in flight now belongs to an older query: invalidate it and drop its results right away.
    const req = ++requestRef.current
    setGroups([])
    setSuggestMessage(null)
    setActive(-1)
    if (!q) {
      setSuggestOpen(false)
      setLoadingSuggest(false)
      return
    }
    setLoadingSuggest(true)
    const handle = window.setTimeout(() => {
      setSuggestOpen(true)
      void suggestSearch(q, filter).then(
        (next) => {
          if (req !== requestRef.current) return
          setGroups(next.groups)
          setSuggestMessage(next.message ?? null)
          setLoadingSuggest(false)
          setActive(next.groups.some((group) => group.items.length) ? 0 : -1)
        },
        () => {
          if (req !== requestRef.current) return
          setGroups([])
          setLoadingSuggest(false)
        },
      )
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(handle)
  }, [query, filter])

  useEffect(() => {
    if (!suggestOpen) return
    function onDown(event: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setSuggestOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [suggestOpen])

  useEffect(() => {
    if (active < 0) return
    const el = listRef.current?.querySelector(`[data-suggest-index="${active}"]`)
    if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest" })
  }, [active])

  function buttonLabel(id: SearchFilter) {
    if (id === "all") return tall ? t("All Filters") : t("All")
    return t(FILTERS.find((item) => item.id === id)?.label ?? "All Filters")
  }

  function go(item: SuggestItem) {
    setSuggestOpen(false)
    setQuery("")
    setGroups([])
    navigate(item.to)
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const q = query.trim()
    if (!q) return
    if (suggestOpen && active >= 0 && flat[active]) {
      go(flat[active])
      return
    }
    setBusy(true)
    setError(null)
    try {
      const path = pathForFilter(filter, q)
      if (path === "invalid-block") {
        setError(t("Enter a block number"))
        return
      }
      if (path === "invalid-tx") {
        setError(t(MSG_TX_NEED_FULL))
        return
      }
      if (path === "invalid-object") {
        setError(t("Enter an object id like 1.2.3"))
        return
      }
      const next = path ?? (filter === "all" ? await quickRouteCached(q) : null) ?? `/search?q=${encodeURIComponent(q)}${filter !== "all" ? `&type=${filter}` : ""}`
      setSuggestOpen(false)
      navigate(next)
      setQuery("")
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (suggestOpen) {
        event.preventDefault()
        setSuggestOpen(false)
        setActive(-1)
      }
      return
    }
    if (!showSuggest || !flat.length) return
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setSuggestOpen(true)
      setActive((value) => (value + 1) % flat.length)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setSuggestOpen(true)
      setActive((value) => (value <= 0 ? flat.length - 1 : value - 1))
    }
  }

  const activeItem = active >= 0 ? flat[active] : undefined

  return (
    <form onSubmit={onSubmit} className="w-full" role="search">
      <div ref={boxRef} className="relative w-full">
        <div className={`flex w-full rounded-lg border border-line bg-card focus-within:border-link focus-within:ring-2 focus-within:ring-link/20 ${tall ? "h-12" : "h-10"}`}>
          <div ref={menuRef} className="relative shrink-0">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={filterOpen}
              aria-label={t("All Filters")}
              onClick={() => {
                setSuggestOpen(false)
                setFilterOpen((value) => !value)
              }}
              className={`flex h-full items-center gap-1 border-e border-line text-ink hover:bg-line/40 ${tall ? "px-3 text-sm" : "px-2.5 text-xs"}`}
            >
              <span className={`truncate ${tall ? "max-w-[9rem]" : "max-w-[6.5rem]"}`}>{buttonLabel(filter)}</span>
              <ChevronDown className={`shrink-0 text-muted transition-transform duration-200 ${filterOpen ? "rotate-180" : ""} ${tall ? "h-4 w-4" : "h-3.5 w-3.5"}`} aria-hidden />
            </button>
            {filterOpen ? (
              <ul
                role="listbox"
                aria-label={t("All Filters")}
                className="absolute start-0 top-full z-50 mt-1 min-w-[12rem] overflow-hidden rounded-lg border border-line bg-card py-1 shadow-lg"
              >
                {FILTERS.map((item) => (
                  <li key={item.id} role="option" aria-selected={filter === item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setFilter(item.id)
                        setFilterOpen(false)
                      }}
                      className={`flex w-full px-3 py-1.5 text-start text-sm hover:bg-line/40 ${filter === item.id ? "bg-tint text-link" : "text-ink"}`}
                    >
                      {t(item.label)}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="relative min-w-0 flex-1">
            <input
              id={id ?? (tall ? "hero-search" : "header-search")}
              value={query}
              autoFocus={autoFocus}
              autoComplete="off"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showSuggest}
              aria-controls={listId}
              aria-activedescendant={activeItem ? `${listId}-${active}` : undefined}
              onChange={(event) => {
                setQuery(event.target.value)
                setError(null)
              }}
              onFocus={() => {
                if (query.trim()) setSuggestOpen(true)
              }}
              onKeyDown={onKeyDown}
              placeholder={t("Search by block, transaction, account, asset, or object ID")}
              title={t("Search by block, transaction, account, asset, or object ID")}
              className={`bx-search h-full w-full border-0 bg-transparent ps-3 pe-14 text-ink outline-none placeholder:text-muted ${tall ? "text-base" : "text-sm"}`}
              aria-label={t("Search the BitShares blockchain")}
            />
            <button
              type="submit"
              disabled={busy}
              className={`absolute top-1 end-1 flex items-center justify-center rounded-md bg-link text-white hover:bg-link-dark disabled:opacity-60 ${tall ? "h-10 w-12" : "h-8 w-10"}`}
              aria-label={t("Search")}
            >
              <Search className={tall ? "h-5 w-5" : "h-4 w-4"} />
            </button>
          </div>
        </div>
        {showSuggest ? (
          <div
            id={listId}
            ref={listRef}
            role="listbox"
            aria-label={t("Search suggestions")}
            className="absolute start-0 top-full z-50 mt-1 max-h-[min(24rem,70vh)] w-max min-w-full max-w-[min(44rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-card py-1 shadow-lg"
          >
            {loadingSuggest && !groups.length ? (
              <p className="px-3 py-2 text-xs text-muted">{t("Searching")}</p>
            ) : !groups.length ? (
              <p className="px-3 py-2 text-xs text-muted">{suggestMessage ? t(suggestMessage) : t("No suggestions")}</p>
            ) : (
              groups.map((group) => {
                let offset = 0
                for (const before of groups) {
                  if (before === group) break
                  offset += before.items.length
                }
                return (
                  <div key={group.kind} className="py-1">
                    <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{t(group.title)}</div>
                    {group.items.map((item, index) => {
                      const flatIndex = offset + index
                      const selected = flatIndex === active
                      return (
                        <button
                          key={`${item.kind}-${item.to}-${item.label}`}
                          type="button"
                          role="option"
                          id={`${listId}-${flatIndex}`}
                          data-suggest-index={flatIndex}
                          aria-selected={selected}
                          onMouseEnter={() => setActive(flatIndex)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => go(item)}
                          className={cn(
                            "flex w-full min-w-0 items-center justify-between gap-3 px-3 py-2 text-start text-sm",
                            selected ? "bg-tint text-link" : "text-ink hover:bg-line/40",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 truncate font-medium" title={item.label}>{t(item.label, item.params)}</span>
                            {item.kind === "account" ? <AccountTags name={item.label} id={item.sub} compact className="shrink-0" /> : null}
                          </span>
                          {item.sub ? <span className="shrink-0 font-mono text-xs text-muted">{item.sub}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                )
              })
            )}
          </div>
        ) : null}
      </div>
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
    </form>
  )
}

function pathForFilter(filter: SearchFilter, q: string): string | null {
  if (filter === "all") return null
  if (filter === "account") return `/search?q=${encodeURIComponent(q)}&type=account`
  if (filter === "asset") return `/search?q=${encodeURIComponent(q)}&type=asset`
  if (filter === "key") return `/search?q=${encodeURIComponent(q)}&type=key`
  if (filter === "block") return /^\d+$/.test(q) ? `/block/${Number(q)}` : "invalid-block"
  if (filter === "tx") return /^(0x)?[0-9a-fA-F]{40}$|^(0x)?[0-9a-fA-F]{64}$/.test(q) ? `/tx/${q.replace(/^0x/i, "").toLowerCase()}` : "invalid-tx"
  if (filter === "object") return /^\d+\.\d+\.\d+$/.test(q) ? routeForObject(q) : "invalid-object"
  return `/search?q=${encodeURIComponent(q)}`
}
