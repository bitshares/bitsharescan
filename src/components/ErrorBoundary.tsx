import { Component, type ErrorInfo, type ReactNode } from "react"
import { autoReloadOnce, errorText, failureStrings, hardReload, isChunkError } from "../lib/recovery.ts"

type Props = {
  children: ReactNode
  /** "app" wraps everything and fills the viewport; "route" sits inside the layout so the header stays usable. */
  scope: "app" | "route"
  /** Clears the error when this value changes (the route boundary passes the current path). */
  resetKey?: string
}

type State = { error: Error | null; resetKey?: string }

/** Catches render and lazy-chunk errors so a failure shows a message and a reload button instead of a white page. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(errorText(error)) }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    // Navigating to another route clears a previous page's error.
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("BitSharesScan render error", error, info.componentStack)
    // A stale lazy chunk is fixed by one fresh load; anything else waits for the user.
    if (isChunkError(error)) autoReloadOnce()
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const text = failureStrings()
    const wrap =
      this.props.scope === "app"
        ? "flex min-h-screen items-center justify-center p-6"
        : "flex items-center justify-center px-4 py-16"
    return (
      <div className={wrap} role="alert" data-bitscan-fallback="1">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{text.title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{text.body}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void hardReload()}
              className="rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
            >
              {text.reload}
            </button>
            <a
              href="#/"
              onClick={() => this.setState({ error: null })}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {text.home}
            </a>
          </div>
          <details className="mt-4 text-left text-xs text-slate-500 dark:text-slate-400">
            <summary className="cursor-pointer">{text.details}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words">{errorText(error)}</pre>
          </details>
        </div>
      </div>
    )
  }
}
