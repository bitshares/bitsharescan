import { useEffect, useRef, useState, type ReactNode } from "react"
import { useFormatTime } from "./Now.tsx"
import { useI18n } from "../lib/i18n.tsx"
import { localeTag } from "../lib/locale.ts"

function useWidth(fallback = 760) {
  const host = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const node = host.current
    if (!node) return
    const measure = () => setWidth(Math.max(320, Math.round(node.clientWidth)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { host, width }
}

export function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const abs = Math.abs(value)
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8
  return value.toLocaleString(localeTag(), { maximumFractionDigits: digits })
}

function compact(value: number): string {
  if (!Number.isFinite(value)) return "—"
  return value.toLocaleString(localeTag(), { notation: "compact", maximumFractionDigits: 2 })
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!(max > min)) return [min]
  return Array.from({ length: count + 1 }, (_, index) => min + ((max - min) * index) / count)
}

/** "Dec-03-2026 10:00:00 PM +UTC" -> "Dec-03 10:00 PM" for axis ticks. */
function axisLabel(text: string): string {
  const [date = "", clock = "", period = ""] = text.split(" ")
  return `${date.slice(0, 6)} ${clock.slice(0, 5)} ${period}`.trim()
}

function Caption({ children }: { children: ReactNode }) {
  return <div className="min-h-5 px-4 pt-3 text-xs text-muted" dir="ltr">{children}</div>
}

export type BandPoint = { time: string; value: number; low: number; high: number; count?: number }

/** A median line with a shaded low–high band, e.g. feed prices per bucket. */
export function BandChart({ points, unit }: { points: BandPoint[]; unit: string }) {
  const { t } = useI18n()
  const formatTime = useFormatTime()
  const { host, width } = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  if (points.length < 1) return <p className="px-4 py-8 text-center text-sm text-muted">{t("No chart data")}</p>
  const height = 240
  const pad = { l: 64, r: 16, t: 12, b: 28 }
  const innerW = width - pad.l - pad.r
  const innerH = height - pad.t - pad.b
  const lo = Math.min(...points.map((p) => (Number.isFinite(p.low) ? p.low : p.value)))
  const hi = Math.max(...points.map((p) => (Number.isFinite(p.high) ? p.high : p.value)))
  const cushion = hi === lo ? Math.abs(hi) * 0.05 || 1 : (hi - lo) * 0.08
  const min = lo - cushion
  const max = hi + cushion
  const x = (index: number) => pad.l + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW)
  const y = (value: number) => pad.t + innerH - ((value - min) / (max - min)) * innerH
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")
  const band = `${points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.high).toFixed(1)}`).join(" ")} ${points
    .map((p, i) => ({ p, i }))
    .reverse()
    .map(({ p, i }) => `L${x(i).toFixed(1)},${y(p.low).toFixed(1)}`)
    .join(" ")} Z`
  const shown = hover == null ? points[points.length - 1]! : points[hover]!
  const xTicks = [0, 0.33, 0.66, 1].map((f) => Math.round(f * (points.length - 1)))
  return (
    <div ref={host}>
      <Caption>
        {formatTime(shown.time)} · {t("Median")} {formatPrice(shown.value)} {unit} · {t("Low")} {formatPrice(shown.low)} · {t("High")} {formatPrice(shown.high)}
        {shown.count != null ? ` · ${t("{n} feeds", { n: shown.count.toLocaleString(localeTag()) })}` : ""}
      </Caption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-60 w-full"
        role="img"
        aria-label={t("Feed price history")}
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          const px = ((event.clientX - rect.left) / rect.width) * width
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(((px - pad.l) / innerW) * (points.length - 1)))))
        }}
        onMouseLeave={() => setHover(null)}
      >
        {niceTicks(min, max).map((tick) => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={y(tick)} y2={y(tick)} stroke="var(--color-line)" />
            <text x={pad.l - 6} y={y(tick) + 4} fontSize="11" textAnchor="end" fill="var(--color-muted)">{formatPrice(tick)}</text>
          </g>
        ))}
        {[...new Set(xTicks)].map((index) => (
          <text key={index} x={x(index)} y={height - 8} fontSize="11" textAnchor="middle" fill="var(--color-muted)">{axisLabel(formatTime(points[index]!.time))}</text>
        ))}
        <path d={band} fill="var(--color-link)" fillOpacity="0.12" stroke="none" />
        <path d={line} fill="none" stroke="var(--color-link)" strokeWidth="2" strokeLinejoin="round" />
        {hover != null ? <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + innerH} stroke="var(--color-muted)" strokeDasharray="3 3" /> : null}
        {hover != null ? <circle cx={x(hover)} cy={y(points[hover]!.value)} r="3.5" fill="var(--color-link)" /> : null}
      </svg>
    </div>
  )
}

export type Candle = { time: string; open: number; high: number; low: number; close: number; volume: number }

/** OHLC candlesticks with a volume strip underneath. */
export function CandleChart({ candles, unit, volumeUnit }: { candles: Candle[]; unit: string; volumeUnit: string }) {
  const { t } = useI18n()
  const formatTime = useFormatTime()
  const { host, width } = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  if (!candles.length) return null
  const height = 340
  const volH = 64
  const pad = { l: 64, r: 16, t: 12, b: 28 }
  const innerW = width - pad.l - pad.r
  const priceH = height - pad.t - pad.b - volH - 10
  const lo = Math.min(...candles.map((c) => c.low))
  const hi = Math.max(...candles.map((c) => c.high))
  const cushion = hi === lo ? Math.abs(hi) * 0.05 || 1 : (hi - lo) * 0.06
  const min = lo - cushion
  const max = hi + cushion
  const maxVol = Math.max(...candles.map((c) => c.volume), 0) || 1
  const step = innerW / candles.length
  const bodyW = Math.max(1, Math.min(14, step * 0.7))
  const x = (index: number) => pad.l + step * index + step / 2
  const y = (value: number) => pad.t + priceH - ((value - min) / (max - min)) * priceH
  const volTop = pad.t + priceH + 10
  const shown = hover == null ? candles[candles.length - 1]! : candles[hover]!
  const xTicks = [0, 0.33, 0.66, 1].map((f) => Math.min(candles.length - 1, Math.round(f * (candles.length - 1))))
  return (
    <div ref={host}>
      <Caption>
        {formatTime(shown.time)} · O {formatPrice(shown.open)} · H {formatPrice(shown.high)} · L {formatPrice(shown.low)} · C {formatPrice(shown.close)} {unit} · {t("Volume")} {compact(shown.volume)} {volumeUnit}
      </Caption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[340px] w-full"
        role="img"
        aria-label={t("Price candles")}
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          const px = ((event.clientX - rect.left) / rect.width) * width
          setHover(Math.max(0, Math.min(candles.length - 1, Math.floor((px - pad.l) / step))))
        }}
        onMouseLeave={() => setHover(null)}
      >
        {niceTicks(min, max).map((tick) => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={y(tick)} y2={y(tick)} stroke="var(--color-line)" />
            <text x={pad.l - 6} y={y(tick) + 4} fontSize="11" textAnchor="end" fill="var(--color-muted)">{formatPrice(tick)}</text>
          </g>
        ))}
        <text x={pad.l - 6} y={volTop + 10} fontSize="10" textAnchor="end" fill="var(--color-muted)">{compact(maxVol)}</text>
        {[...new Set(xTicks)].map((index) => (
          <text key={index} x={x(index)} y={height - 8} fontSize="11" textAnchor="middle" fill="var(--color-muted)">{axisLabel(formatTime(candles[index]!.time))}</text>
        ))}
        {candles.map((c, index) => {
          const up = c.close >= c.open
          const color = up ? "var(--color-success)" : "var(--color-danger)"
          const top = y(Math.max(c.open, c.close))
          const bottom = y(Math.min(c.open, c.close))
          const vh = (c.volume / maxVol) * volH
          return (
            <g key={c.time} opacity={hover == null || hover === index ? 1 : 0.75}>
              <line x1={x(index)} x2={x(index)} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth="1" />
              <rect x={x(index) - bodyW / 2} y={top} width={bodyW} height={Math.max(1, bottom - top)} fill={color} />
              <rect x={x(index) - bodyW / 2} y={volTop + volH - vh} width={bodyW} height={Math.max(vh, c.volume > 0 ? 1 : 0)} fill={color} fillOpacity="0.45" />
            </g>
          )
        })}
        {hover != null ? <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={volTop + volH} stroke="var(--color-muted)" strokeDasharray="3 3" /> : null}
      </svg>
    </div>
  )
}

/** Small segmented control used for chart windows and candle intervals. */
export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; label: string }) {
  return (
    <div className="inline-flex flex-wrap gap-1" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-2 py-1 text-xs font-medium ${option.value === value ? "bg-link text-white" : "text-muted hover:bg-line/50 hover:text-ink"}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
