import { useCallback } from "react"
import { useSearchParams } from "react-router-dom"

/**
 * A string choice kept in the URL query (`#/rankings?range=7d`), so a refresh, a shared link and the back
 * button all keep it. The default value is left out of the URL to keep links short. Unknown values fall back
 * to the default. Writes replace the history entry, so changing a filter does not fill the back stack.
 */
export function useUrlState<T extends string>(key: string, fallback: T, allowed?: readonly T[]): [T, (value: T) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get(key)
  const value = raw !== null && (!allowed || (allowed as readonly string[]).includes(raw)) ? (raw as T) : fallback
  const set = useCallback(
    (next: T) => {
      setParams(
        (prev) => {
          const copy = new URLSearchParams(prev)
          if (next === fallback || next === "") copy.delete(key)
          else copy.set(key, next)
          return copy
        },
        { replace: true },
      )
    },
    [key, fallback, setParams],
  )
  return [value, set]
}

/** A positive whole number in the URL (page, top-N). */
export function useUrlNumber(key: string, fallback: number, allowed?: readonly number[]): [number, (value: number) => void] {
  const [text, setText] = useUrlState<string>(key, String(fallback))
  const parsed = Number(text)
  const value = Number.isFinite(parsed) && parsed > 0 && (!allowed || allowed.includes(parsed)) ? Math.floor(parsed) : fallback
  return [value, (next: number) => setText(String(next))]
}

/** A boolean flag in the URL: present as `1`/`0` only when it differs from the default. */
export function useUrlFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const [text, setText] = useUrlState<string>(key, fallback ? "1" : "0", ["0", "1"])
  return [text === "1", (next: boolean) => setText(next ? "1" : "0")]
}
