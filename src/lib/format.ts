import { getLanguage, localeTag, type Lang } from "./locale.ts"
import { getTimeMode, timeZoneSuffix } from "./timePref.ts"

function numberLocale() {
  return localeTag()
}

function isCjk() {
  const lang = getLanguage()
  return lang === "zh" || lang === "zh-TW" || lang === "ja" || lang === "ko"
}

export function asBig(value: string | number | bigint | null | undefined): bigint {
  if (typeof value === "bigint") return value
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0n
    return BigInt(Math.trunc(value))
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim())
  return 0n
}

export function groupInt(value: string): string {
  const neg = value.startsWith("-")
  const digits = neg ? value.slice(1) : value
  const body = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return neg ? `-${body}` : body
}

export function formatInt(value: string | number | bigint | null | undefined): string {
  return groupInt(asBig(value).toString())
}

export function formatRaw(
  amount: string | number | bigint | null | undefined,
  precision: number,
  trim = true,
): string {
  if (amount == null || amount === "") return "—"
  if (typeof amount === "string" && !/^-?\d+$/.test(amount.trim())) return amount
  const bi = asBig(amount)
  const neg = bi < 0n
  const v = neg ? -bi : bi
  const prec = Math.max(0, precision)
  const scale = 10n ** BigInt(prec)
  const whole = v / scale
  let frac = prec > 0 ? (v % scale).toString().padStart(prec, "0") : ""
  if (trim) frac = frac.replace(/0+$/, "")
  const body = frac ? `${groupInt(whole.toString())}.${frac}` : groupInt(whole.toString())
  return neg ? `-${body}` : body
}

/** Voting stake stored as core satoshis, always shown with 5 decimal places. */
export function formatStake(amount: string | number | bigint | null | undefined): string {
  return formatRaw(amount, 5, false)
}

export function toFloat(amount: string | number | bigint | null | undefined, precision: number): number {
  const bi = asBig(amount)
  const neg = bi < 0n
  const v = neg ? -bi : bi
  const scale = 10n ** BigInt(Math.max(precision, 0))
  const whole = Number(v / scale)
  const frac = Number(v % scale) / Number(scale)
  return (neg ? -1 : 1) * (whole + frac)
}

export function formatSignificant(value: number, digits = 8): string {
  if (!Number.isFinite(value)) return "—"
  const abs = Math.abs(value)
  if (abs === 0) return "0"
  if (abs >= 1) return value.toLocaleString(numberLocale(), { maximumFractionDigits: 2 })
  return value.toLocaleString(numberLocale(), { maximumSignificantDigits: digits })
}

/** Decimal places for one market price: about six significant digits, with an extra place from 100 to 9,999. */
export function priceFractionDigits(typical: number, assetPrecision = 8): number {
  // A price is a ratio of two amounts, so tiny prices (BTS in BTC is 1.6e-8) need more places than either precision.
  const cap = Math.max(14, Math.max(0, assetPrecision))
  if (!(typical > 0) || !Number.isFinite(typical)) return Math.min(4, cap)
  const mag = Math.floor(Math.log10(typical))
  const sig = typical >= 100 && typical < 10_000 ? 7 : 6
  return Math.max(0, Math.min(cap, sig - 1 - mag))
}

/** One fixed count for an amount or total column, never past the asset precision. */
export function columnFractionDigits(precision: number, typical: number, mode: "amount" | "total"): number {
  const cap = Math.max(0, Math.min(8, precision))
  if (mode === "total") return cap
  if (!(typical > 0) || !Number.isFinite(typical) || typical >= 1) return Math.min(cap, 4)
  const mag = Math.floor(Math.log10(typical))
  return Math.min(cap, Math.max(4, 4 - mag))
}

export function formatFixed(value: number | null | undefined, digits: number): string {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  const places = Math.max(0, Math.min(14, digits))
  return n.toLocaleString(numberLocale(), { minimumFractionDigits: places, maximumFractionDigits: places })
}

/** Fixed decimals up to `maxDigits`, dropping trailing zeros but never fewer than `minDigits` places. */
export function formatTrimmed(value: number | null | undefined, maxDigits: number, minDigits = 2): string {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  const max = Math.max(0, Math.min(14, maxDigits))
  return n.toLocaleString(numberLocale(), { minimumFractionDigits: Math.min(minDigits, max), maximumFractionDigits: max })
}

export function formatDecimal(value: string | number | null | undefined, maxDigits = 8): string {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  const abs = Math.abs(n)
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : maxDigits
  return n.toLocaleString(numberLocale(), { maximumFractionDigits: digits })
}

/**
 * Large numbers, one style per locale: 万/亿 (萬/億, 万/億, 만/억) in CJK, K/M/B in English, and the
 * CLDR short form elsewhere. Below the first unit the value is shown in full with grouping.
 */
export function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const loc = numberLocale()
  const compactFrom = isCjk() ? 1e4 : 1e3
  if (Math.abs(value) < compactFrom) return value.toLocaleString(loc, { maximumFractionDigits: 2 })
  return new Intl.NumberFormat(loc, { notation: "compact", compactDisplay: "short", maximumFractionDigits: 2 }).format(value)
}

/** A count or amount in a table cell: exact below 10,000, compact above, so one column never mixes styles. */
export function formatCount(value: number | string | bigint | null | undefined): string {
  if (value == null || value === "") return "—"
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  return Math.abs(n) < 1e4 ? n.toLocaleString(numberLocale(), { maximumFractionDigits: 2 }) : compactNumber(n)
}

/** Full grouped value for a tooltip next to a compact number. */
export function fullNumber(value: number | string | bigint | null | undefined): string {
  if (value == null || value === "") return ""
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? Math.round(n).toLocaleString(numberLocale()) : ""
}

export function compactUsd(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const sign = value < 0 ? "-" : ""
  return `${sign}$${compactNumber(Math.abs(value)).replace(/^-/, "")}`
}

/** Etherscan-style parenthetical USD, e.g. ($1,878.22). */
export function formatUsdParen(value: number): string {
  if (!Number.isFinite(value)) return ""
  const abs = Math.abs(value)
  const digits = abs >= 0.01 ? 2 : abs >= 0.0001 ? 4 : 6
  const body = abs.toLocaleString(numberLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return `${value < 0 ? "-" : ""}($${body})`
}

export function parseChainTime(iso: string | null | undefined): number {
  if (!iso) return Number.NaN
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) return Date.parse(iso)
  return Date.parse(`${iso}Z`)
}

function pad2(n: number) {
  return String(n).padStart(2, "0")
}

/** "2026-12-06 07:53:30", read in UTC or in the browser's zone. */
function isoClock(when: Date, utc: boolean): string {
  const y = utc ? when.getUTCFullYear() : when.getFullYear()
  const mo = utc ? when.getUTCMonth() : when.getMonth()
  const d = utc ? when.getUTCDate() : when.getDate()
  const h = utc ? when.getUTCHours() : when.getHours()
  const mi = utc ? when.getUTCMinutes() : when.getMinutes()
  const s = utc ? when.getUTCSeconds() : when.getSeconds()
  return `${y}-${pad2(mo + 1)}-${pad2(d)} ${pad2(h)}:${pad2(mi)}:${pad2(s)}`
}

/** "UTC" or a short offset such as "UTC+8" / "UTC+5:30" for a zone label in parentheses. */
function zoneLabel(when: Date, utc: boolean): string {
  if (utc) return "UTC"
  const minutes = -when.getTimezoneOffset()
  const sign = minutes >= 0 ? "+" : "-"
  const abs = Math.abs(minutes)
  const mins = abs % 60
  return `UTC${sign}${Math.floor(abs / 60)}${mins ? `:${pad2(mins)}` : ""}`
}

/** Every language except English reads a numeric 24-hour date: 2026-12-06 07:53:30 (UTC+8). */
function numericDates() {
  return getLanguage() !== "en"
}

export function formatTime(iso: string | null | undefined, withZone = true): string {
  const t = parseChainTime(iso)
  if (!Number.isFinite(t)) return "—"
  const when = new Date(t)
  const utc = getTimeMode() === "utc"
  if (numericDates()) {
    const clock = isoClock(when, utc)
    return withZone ? `${clock} (${zoneLabel(when, utc)})` : clock
  }
  const formatted = when.toLocaleString(numberLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: utc ? "UTC" : undefined,
  })
  return withZone ? `${formatted} ${timeZoneSuffix(when)}` : formatted
}

const SCAN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/**
 * Timestamp for tables and detail pages. English keeps the Etherscan style ("Nov-28-2026 11:33:35 AM +UTC");
 * every other language uses "2026-12-06 07:53:30 (UTC+8)". `zone` is the existing UTC / local setting.
 */
export function formatScanTime(iso: string | null | undefined, zone: "utc" | "local"): string {
  const t = parseChainTime(iso)
  if (!Number.isFinite(t)) return "—"
  const when = new Date(t)
  const useUtc = zone === "utc"
  if (numericDates()) return `${isoClock(when, useUtc)} (${zoneLabel(when, useUtc)})`
  const year = useUtc ? when.getUTCFullYear() : when.getFullYear()
  const month = SCAN_MONTHS[useUtc ? when.getUTCMonth() : when.getMonth()] ?? "Jan"
  const day = String(useUtc ? when.getUTCDate() : when.getDate()).padStart(2, "0")
  let hours = useUtc ? when.getUTCHours() : when.getHours()
  const minutes = String(useUtc ? when.getUTCMinutes() : when.getMinutes()).padStart(2, "0")
  const seconds = String(useUtc ? when.getUTCSeconds() : when.getSeconds()).padStart(2, "0")
  const period = hours >= 12 ? "PM" : "AM"
  hours = hours % 12 || 12
  const clock = `${String(hours).padStart(2, "0")}:${minutes}:${seconds} ${period}`
  const suffix = useUtc ? "+UTC" : shortLocalOffset(when)
  return `${month}-${day}-${year} ${clock} ${suffix}`
}

function shortLocalOffset(at: Date): string {
  const minutes = -at.getTimezoneOffset()
  const sign = minutes >= 0 ? "+" : "-"
  const abs = Math.abs(minutes)
  const hours = String(Math.floor(abs / 60)).padStart(2, "0")
  const mins = abs % 60
  return mins ? `UTC${sign}${hours}:${String(mins).padStart(2, "0")}` : `UTC${sign}${hours}`
}

/** Locale-independent "2026-12-06 07:53:30" for CSV files, in UTC or the browser's zone. */
export function formatIsoTime(iso: string | null | undefined, zone: "utc" | "local"): string {
  const t = parseChainTime(iso)
  if (!Number.isFinite(t)) return ""
  return isoClock(new Date(t), zone === "utc")
}

export function unixTimestamp(iso: string | null | undefined): string {
  const t = parseChainTime(iso)
  if (!Number.isFinite(t)) return "—"
  return String(Math.floor(t / 1000))
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  const t = parseChainTime(iso)
  if (!Number.isFinite(t)) return "—"
  const rtf = new Intl.RelativeTimeFormat(numberLocale(), { numeric: "always" })
  // Deadlines (repay by, auto-disable, proposal expiry) are in the future: say "in 3 days", not "0 seconds ago".
  // A block a few seconds ahead of the local clock still reads as just now.
  const future = t - now > 60_000
  const sign = future ? 1 : -1
  const sec = future ? Math.round((t - now) / 1000) : Math.max(0, Math.round((now - t) / 1000))
  if (sec < 60) return rtf.format(sign * sec, "second")
  const min = Math.floor(sec / 60)
  if (min < 60) return rtf.format(sign * min, "minute")
  const hr = Math.floor(min / 60)
  if (hr < 48) return rtf.format(sign * hr, "hour")
  const day = Math.floor(hr / 24)
  if (day < 60) return rtf.format(sign * day, "day")
  const months = calendarMonthsBetween(future ? now : t, future ? t : now)
  if (months < 24) return rtf.format(sign * Math.max(1, months), "month")
  return rtf.format(sign * Math.max(1, Math.floor(months / 12)), "year")
}

/** Whole calendar months from `fromMs` to `toMs` (UTC). */
export function calendarMonthsBetween(fromMs: number, toMs: number): number {
  const from = new Date(fromMs)
  const to = new Date(toMs)
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
  const fromTime = ((from.getUTCDate() * 24 + from.getUTCHours()) * 60 + from.getUTCMinutes()) * 60 + from.getUTCSeconds()
  const toTime = ((to.getUTCDate() * 24 + to.getUTCHours()) * 60 + to.getUTCMinutes()) * 60 + to.getUTCSeconds()
  if (toTime < fromTime) months -= 1
  return Math.max(0, months)
}

/** time_point_sec::maximum() (2106-02-07T06:28:15) and other far-future values mean "never". */
export function isNeverTime(iso: string | null | undefined): boolean {
  if (!iso) return false
  const t = parseChainTime(iso)
  return iso.startsWith("2106") || (Number.isFinite(t) && new Date(t).getUTCFullYear() >= 2100)
}

export function shortHash(value: string | null | undefined, left = 10, right = 8): string {
  if (!value) return "—"
  if (value.length <= left + right + 1) return value
  return `${value.slice(0, left)}…${value.slice(-right)}`
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—"
  const loc = numberLocale()
  const unit = (count: number, name: "day" | "hour" | "minute" | "second") =>
    new Intl.NumberFormat(loc, { style: "unit", unit: name, unitDisplay: "long" }).format(count)
  if (seconds % 86400 === 0 && seconds >= 86400) return unit(seconds / 86400, "day")
  if (seconds % 3600 === 0 && seconds >= 3600) return unit(seconds / 3600, "hour")
  if (seconds % 60 === 0 && seconds >= 60) return unit(seconds / 60, "minute")
  return unit(seconds, "second")
}

export function percentFromScale(value: number, denom = 10000): string {
  if (!Number.isFinite(value)) return "—"
  return `${(value / denom) * 100}%`
}

/** GRAPHENE_100_PERCENT = 10,000 = 100%. Use for liquidity pool fees and asset market fees, not SameT or Credit. */
export function protocolPercent(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  return `${(n / 100).toLocaleString(numberLocale(), { maximumFractionDigits: 2 })}%`
}

/** GRAPHENE_FEE_RATE_DENOM = 1,000,000 = 100%. Use for SameT and Credit `fee_rate` (10,000 = 1%). */
export function feeRatePercent(value: number | string | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return "—"
  return `${(n / 10000).toLocaleString(numberLocale(), { maximumFractionDigits: 4 })}%`
}

const MEMBERSHIP: Record<Lang, { lifetime: string; basic: string; annual: string }> = {
  en: { lifetime: "Lifetime", basic: "Basic", annual: "Annual" },
  zh: { lifetime: "终身", basic: "普通", annual: "年费" },
  "zh-TW": { lifetime: "終身", basic: "普通", annual: "年費" },
  ko: { lifetime: "평생", basic: "일반", annual: "연간" },
  ru: { lifetime: "Пожизненный", basic: "Базовый", annual: "Годовой" },
  ja: { lifetime: "生涯会員", basic: "一般", annual: "年会費" },
  vi: { lifetime: "Trọn đời", basic: "Cơ bản", annual: "Hàng năm" },
  id: { lifetime: "Seumur hidup", basic: "Dasar", annual: "Tahunan" },
  es: { lifetime: "Vitalicio", basic: "Básico", annual: "Anual" },
  pt: { lifetime: "Vitalício", basic: "Básico", annual: "Anual" },
  fr: { lifetime: "À vie", basic: "Basique", annual: "Annuel" },
  ar: { lifetime: "مدى الحياة", basic: "أساسي", annual: "سنوي" },
  fa: { lifetime: "مادام‌العمر", basic: "پایه", annual: "سالانه" },
  uk: { lifetime: "Довічний", basic: "Базовий", annual: "Річний" },
  tr: { lifetime: "Ömür boyu", basic: "Temel", annual: "Yıllık" },
  de: { lifetime: "Lebenslang", basic: "Basis", annual: "Jährlich" },
  hi: { lifetime: "आजीवन", basic: "सामान्य", annual: "वार्षिक" },
  th: { lifetime: "ตลอดชีพ", basic: "ทั่วไป", annual: "รายปี" },
  it: { lifetime: "A vita", basic: "Base", annual: "Annuale" },
  pl: { lifetime: "Dożywotnie", basic: "Podstawowe", annual: "Roczne" },
  nl: { lifetime: "Levenslang", basic: "Basis", annual: "Jaarlijks" },
  ur: { lifetime: "تاحیات", basic: "بنیادی", annual: "سالانہ" },
  he: { lifetime: "לכל החיים", basic: "בסיסי", annual: "שנתי" },
  bn: { lifetime: "আজীবন", basic: "সাধারণ", annual: "বার্ষিক" },
  ms: { lifetime: "Sepanjang hayat", basic: "Asas", annual: "Tahunan" },
}

export function membershipOf(expiration: string | undefined): { label: string; className: string } {
  const t = parseChainTime(expiration)
  const labels = MEMBERSHIP[getLanguage()]
  if (!expiration || expiration.startsWith("2106") || (Number.isFinite(t) && new Date(t).getUTCFullYear() >= 2100)) {
    return { label: labels.lifetime, className: "bg-[#e7f6ef] text-success" }
  }
  if (!Number.isFinite(t) || t < Date.now()) {
    return { label: labels.basic, className: "bg-canvas text-muted" }
  }
  return { label: labels.annual, className: "bg-[#e8f4fb] text-link" }
}

/** Trim float noise so 20.0000001 renders as 20%. Integers have no decimals. */
export function formatFeePercent(value: number): string {
  if (!Number.isFinite(value)) return "—"
  return `${Number(value.toFixed(6))}%`
}

/** Official bitshares-ui sentinels for membership_expiration_date in the Fee Allocation table. */
export function membershipExpirationDisplay(date: string): { kind: "never" } | { kind: "na" } | { kind: "date"; value: string } {
  if (date === "1969-12-31T23:59:59") return { kind: "never" }
  if (date === "1970-01-01T00:00:00") return { kind: "na" }
  return { kind: "date", value: date }
}
