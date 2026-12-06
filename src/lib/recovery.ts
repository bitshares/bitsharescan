/**
 * Recovery helpers shared by the error boundaries. The pre-mount twin of this logic lives in the inline
 * boot script in index.html (it has to run before any bundle loads); keep the two in step.
 */

/** Firefox: "error loading dynamically imported module". Chromium: "Failed to fetch dynamically imported module". Safari: "Importing a module script failed". */
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Loading chunk|Loading CSS chunk|Unable to preload CSS/i
const RELOAD_KEY = "bitscan.boot-reload"
const RELOAD_WINDOW_MS = 60_000

export function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  try {
    return String(error)
  } catch {
    return "Unknown error"
  }
}

/** True when the error looks like a lazy chunk or module script that failed to download (usually a stale deploy). */
export function isChunkError(error: unknown): boolean {
  return CHUNK_ERROR.test(errorText(error))
}

/** Drops the service worker and its caches so the next load comes straight from the network. */
async function clearOfflineCaches() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      await Promise.all(regs.map((reg) => reg.unregister()))
    }
  } catch {
    /* ignore */
  }
  try {
    if ("caches" in window) {
      const keys = await caches.keys()
      await Promise.all(keys.filter((key) => key.startsWith("bitscan-")).map((key) => caches.delete(key)))
    }
  } catch {
    /* ignore */
  }
}

/** Reloads from the network: clears the offline caches and adds a throwaway query so no CDN or HTTP cache can answer with a stale index.html. */
export async function hardReload() {
  await Promise.race([clearOfflineCaches(), new Promise((resolve) => setTimeout(resolve, 2500))])
  const url = new URL(window.location.href)
  url.searchParams.set("r", Date.now().toString(36))
  window.location.replace(url.toString())
}

/** One automatic hard reload per minute per tab; never loops, and never fires when sessionStorage is unavailable. */
export function autoReloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0
    if (Date.now() - last < RELOAD_WINDOW_MS) return false
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    return false
  }
  void hardReload()
  return true
}

/** Removes the cache-busting `r` query once the app is up, so shared links stay clean. */
export function stripReloadParam() {
  try {
    const url = new URL(window.location.href)
    if (!url.searchParams.has("r")) return
    url.searchParams.delete("r")
    window.history.replaceState(window.history.state, "", url.toString())
  } catch {
    /* ignore */
  }
}

type Strings = { title: string; body: string; reload: string; home: string; details: string }

const STRINGS: Record<string, Strings> = {
  en: {
    title: "This page could not be displayed",
    body: "Something went wrong while loading BitSharesScan. This is usually a stale cached copy or a dropped connection. Reloading normally fixes it.",
    reload: "Reload",
    home: "Go to home",
    details: "Technical details",
  },
  zh: {
    title: "页面无法显示",
    body: "加载 BitSharesScan 时出了问题，通常是缓存了旧版本或网络中断。重新加载一般就能恢复。",
    reload: "重新加载",
    home: "回到首页",
    details: "技术细节",
  },
  "zh-TW": {
    title: "頁面無法顯示",
    body: "載入 BitSharesScan 時發生問題，通常是快取了舊版本或網路中斷。重新載入一般就能恢復。",
    reload: "重新載入",
    home: "回到首頁",
    details: "技術細節",
  },
  ja: {
    title: "ページを表示できませんでした",
    body: "BitSharesScan の読み込み中に問題が発生しました。古いキャッシュや接続の中断が原因のことが多く、再読み込みで直ります。",
    reload: "再読み込み",
    home: "ホームへ",
    details: "技術的な詳細",
  },
  ko: {
    title: "페이지를 표시할 수 없습니다",
    body: "BitSharesScan을 불러오는 중 문제가 발생했습니다. 오래된 캐시나 연결 끊김이 원인인 경우가 많으며 새로고침하면 해결됩니다.",
    reload: "새로고침",
    home: "홈으로",
    details: "기술 정보",
  },
  ru: {
    title: "Не удалось показать страницу",
    body: "При загрузке BitSharesScan произошла ошибка. Обычно это устаревший кеш или обрыв соединения; перезагрузка помогает.",
    reload: "Перезагрузить",
    home: "На главную",
    details: "Технические подробности",
  },
}

export function failureStrings(): Strings {
  const lang = (document.documentElement.lang || "en").toLowerCase()
  if (lang.startsWith("zh-tw") || lang.startsWith("zh-hk") || lang.startsWith("zh-hant")) return STRINGS["zh-TW"]
  return STRINGS[lang.split("-")[0]] ?? STRINGS.en
}
