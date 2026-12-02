import { useEffect, useSyncExternalStore } from "react"
import { ensureAccountRoleTags, subscribeAccountTags, TAG_CLASS, tagsForAccount } from "../lib/labels.ts"
import { useI18n } from "../lib/i18n.tsx"
import { cn } from "../lib/utils.ts"

let epoch = 0
const original = subscribeAccountTags
function subscribe(fn: () => void) {
  return original(() => {
    epoch += 1
    fn()
  })
}
function getEpoch() {
  return epoch
}

export function AccountTags({
  id,
  name,
  compact = false,
  className,
}: {
  id?: string | null
  name?: string | null
  compact?: boolean
  className?: string
}) {
  const { t } = useI18n()
  useSyncExternalStore(subscribe, getEpoch, getEpoch)
  useEffect(() => {
    void ensureAccountRoleTags()
  }, [])
  const tags = tagsForAccount(id, name)
  if (!tags.length) return null
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {tags.map((tag) => (
        <span
          key={tag.kind}
          className={cn(
            "rounded-full font-medium leading-none",
            compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-xs",
            TAG_CLASS[tag.kind],
          )}
        >
          {tag.detail ? `${t(tag.label)} · ${tag.detail}` : t(tag.label)}
        </span>
      ))}
    </span>
  )
}
