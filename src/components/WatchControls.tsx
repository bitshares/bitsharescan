import { Pencil, Star, StickyNote } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"
import { Link } from "react-router-dom"
import { useI18n } from "../lib/i18n.tsx"
import {
  getNote,
  getWatchStore,
  isWatched,
  setNote,
  subscribeWatchlist,
  toggleWatch,
  type WatchKind,
} from "../lib/watchlist.ts"
import { cn } from "../lib/utils.ts"

function useWatchSnapshot() {
  return useSyncExternalStore(subscribeWatchlist, getWatchStore, getWatchStore)
}

export function WatchStar({ kind, id, label }: { kind: WatchKind; id: string; label?: string }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const watched = isWatched(kind, id)
  return (
    <button
      type="button"
      className={cn(
        "bx-tap inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-canvas",
        watched ? "text-amber-500" : "text-muted hover:text-amber-500",
      )}
      aria-pressed={watched}
      aria-label={watched ? t("Remove from watchlist") : t("Add to watchlist")}
      title={watched ? t("Remove from watchlist") : t("Add to watchlist")}
      onClick={() => toggleWatch(kind, id, label)}
    >
      <Star className="h-4 w-4" fill={watched ? "currentColor" : "none"} />
    </button>
  )
}

// Which notes have their editor open. Lives outside React so the header button and the card below it stay in sync.
const editing = new Set<string>()
const editListeners = new Set<() => void>()
let editEpoch = 0
function setEditing(key: string, on: boolean) {
  if (editing.has(key) === on) return
  if (on) editing.add(key)
  else editing.delete(key)
  editEpoch += 1
  for (const fn of editListeners) fn()
}
function useEditing(key: string) {
  useSyncExternalStore(
    (fn) => {
      editListeners.add(fn)
      return () => editListeners.delete(fn)
    },
    () => editEpoch,
    () => editEpoch,
  )
  return editing.has(key)
}

/** Small icon button for a page header row: opens the note editor (add) or edits the saved note. */
export function NoteButton({ kind, id }: { kind: WatchKind; id: string }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const key = `${kind}:${id}`
  const open = useEditing(key)
  const has = Boolean(getNote(kind, id)?.text.trim())
  const label = has ? t("Edit note") : t("Add note")
  return (
    <button
      type="button"
      className={cn(
        "bx-tap inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-canvas",
        has || open ? "text-link" : "text-muted hover:text-link",
      )}
      aria-pressed={open}
      aria-label={label}
      title={label}
      onClick={() => setEditing(key, !open)}
    >
      <StickyNote className="h-4 w-4" fill={has ? "currentColor" : "none"} fillOpacity={has ? 0.18 : 0} />
      <span className="hidden sm:inline">{has ? t("Note") : t("Add note")}</span>
    </button>
  )
}

/** Below the page header: one compact read-only card once a note is saved (with Edit), or the editor while editing. Nothing when empty. */
export function PrivateNote({ kind, id }: { kind: WatchKind; id: string }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const key = `${kind}:${id}`
  const open = useEditing(key)
  const saved = getNote(kind, id)?.text ?? ""
  useEffect(() => () => setEditing(key, false), [key])
  if (open) return <PrivateNoteEditor kind={kind} id={id} onDone={() => setEditing(key, false)} />
  if (!saved.trim()) return null
  return (
    <div className="mb-4 flex max-w-xl items-start gap-3 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink" data-private-note="">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium uppercase tracking-wide text-muted">{t("Private note")}</div>
        <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap break-words">{saved}</p>
      </div>
      <button
        type="button"
        onClick={() => setEditing(key, true)}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-link hover:bg-card"
      >
        <Pencil className="h-3 w-3" /> {t("Edit note")}
      </button>
    </div>
  )
}

function PrivateNoteEditor({ kind, id, onDone }: { kind: WatchKind; id: string; onDone: () => void }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const saved = getNote(kind, id)?.text ?? ""
  const [draft, setDraft] = useState(saved)
  useEffect(() => {
    setDraft(getNote(kind, id)?.text ?? "")
  }, [kind, id])
  const dirty = draft !== saved

  return (
    <div className="mb-4 max-w-xl rounded-lg border border-line bg-card p-3" data-private-note-editor="">
      <label className="block text-sm font-medium text-ink" htmlFor={`note-${kind}-${id}`}>
        {t("Private note")}
      </label>
      <p className="mb-2 text-xs text-muted">{t("Stored only in this browser. It is not sent to any server.")}</p>
      <textarea
        id={`note-${kind}-${id}`}
        value={draft}
        maxLength={2000}
        rows={3}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        placeholder={t("Add a private note")}
        className="w-full resize-y rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-link focus:ring-2 focus:ring-link/20"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!dirty}
          onClick={() => {
            setNote(kind, id, draft)
            onDone()
          }}
          className="rounded-md bg-link px-3 py-1.5 text-xs font-medium text-white hover:bg-link-dark disabled:opacity-50"
        >
          {t("Save note")}
        </button>
        <button type="button" onClick={onDone} className="rounded-md px-3 py-1.5 text-xs font-medium text-muted hover:bg-canvas hover:text-ink">
          {t("Cancel")}
        </button>
        {saved.trim() ? (
          <button
            type="button"
            onClick={() => {
              setNote(kind, id, "")
              onDone()
            }}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-muted hover:bg-canvas hover:text-danger"
          >
            {t("Delete note")}
          </button>
        ) : null}
        <Link to="/watchlist" className="ms-auto text-xs text-link hover:underline">
          {t("Watchlist")}
        </Link>
      </div>
    </div>
  )
}
