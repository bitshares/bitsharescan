import { Star } from "lucide-react"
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
        "inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-canvas",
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

export function PrivateNoteHint({ kind, id }: { kind: WatchKind; id: string }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const note = getNote(kind, id)
  if (!note?.text.trim()) return null
  return (
    <div className="mt-2 max-w-xl rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink">
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted">{t("Private note")}</div>
      <p className="mt-0.5 whitespace-pre-wrap break-words">{note.text}</p>
      <p className="mt-1 text-[11px] text-muted">{t("Stored only in this browser.")}</p>
    </div>
  )
}

export function PrivateNoteEditor({ kind, id }: { kind: WatchKind; id: string }) {
  const { t } = useI18n()
  useWatchSnapshot()
  const saved = getNote(kind, id)?.text ?? ""
  const [draft, setDraft] = useState(saved)
  const [savedAt, setSavedAt] = useState(false)
  useEffect(() => {
    setDraft(getNote(kind, id)?.text ?? "")
    setSavedAt(false)
  }, [kind, id])
  const dirty = draft !== saved

  return (
    <div className="mt-3 max-w-xl rounded-lg border border-line bg-card p-3">
      <label className="block text-sm font-medium text-ink" htmlFor={`note-${kind}-${id}`}>
        {t("Private note")}
      </label>
      <p className="mb-2 text-xs text-muted">{t("Stored only in this browser. It is not sent to any server.")}</p>
      <textarea
        id={`note-${kind}-${id}`}
        value={draft}
        maxLength={2000}
        rows={3}
        onChange={(event) => {
          setDraft(event.target.value)
          setSavedAt(false)
        }}
        placeholder={t("Add a private note")}
        className="w-full resize-y rounded-lg border border-line bg-page px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-link focus:ring-2 focus:ring-link/20"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!dirty}
          onClick={() => {
            setNote(kind, id, draft)
            setSavedAt(true)
          }}
          className="rounded-md bg-link px-3 py-1.5 text-xs font-medium text-white hover:bg-link-dark disabled:opacity-50"
        >
          {t("Save note")}
        </button>
        {saved.trim() ? (
          <button
            type="button"
            onClick={() => {
              setNote(kind, id, "")
              setDraft("")
              setSavedAt(false)
            }}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-muted hover:bg-canvas hover:text-ink"
          >
            {t("Delete note")}
          </button>
        ) : null}
        {savedAt && !dirty ? <span className="text-xs text-success">{t("Saved")}</span> : null}
        <Link to="/watchlist" className="ms-auto text-xs text-link hover:underline">
          {t("Watchlist")}
        </Link>
      </div>
    </div>
  )
}
