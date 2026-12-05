import { useMemo, useState } from "react"
import { formatDecimal, formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"

export type SeriesPoint = { date: string; value: number }
export type ChartSeries = {
  id: string
  label: string
  points: SeriesPoint[]
  color?: string
  unit?: string
  digits?: number
}

const COLORS = ["#0784c3", "#00a186", "#d97706", "#7c3aed", "#e11d48", "#0f766e"]

function formatValue(value: number, digits: number, integer: boolean) {
  if (integer || digits <= 0) return formatInt(Math.round(value))
  return formatDecimal(value, digits)
}

export function MultiSeriesChart({
  series,
  integer = false,
  empty = "No chart data",
}: {
  series: ChartSeries[]
  integer?: boolean
  empty?: string
}) {
  const { t } = useI18n()
  const [hover, setHover] = useState<number | null>(null)
  const dates = useMemo(() => {
    const set = new Set<string>()
    for (const row of series) for (const point of row.points) if (point.date) set.add(point.date)
    return [...set].sort()
  }, [series])

  const aligned = useMemo(() => {
    return series.map((row, index) => {
      const map = new Map(row.points.map((point) => [point.date, point.value]))
      return {
        ...row,
        color: row.color ?? COLORS[index % COLORS.length],
        values: dates.map((date) => map.get(date) ?? 0),
      }
    })
  }, [series, dates])

  if (!dates.length || !aligned.length) {
    return <p className="px-4 py-8 text-center text-sm text-muted">{t(empty)}</p>
  }

  const width = 760
  const height = 240
  const pad = { l: 56, r: 16, t: 16, b: 28 }
  const innerW = width - pad.l - pad.r
  const innerH = height - pad.t - pad.b
  const max = Math.max(1, ...aligned.flatMap((row) => row.values))
  const xAt = (index: number) => pad.l + (dates.length <= 1 ? innerW / 2 : (index / (dates.length - 1)) * innerW)
  const yAt = (value: number) => pad.t + innerH - (value / max) * innerH
  const labelEvery = Math.ceil(dates.length / 7)
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((part) => part * max)
  const tickDigits = aligned[0]?.digits ?? (integer ? 0 : 2)

  function nearest(clientX: number, svg: SVGSVGElement) {
    const rect = svg.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * width
    let best = 0
    let bestDist = Number.POSITIVE_INFINITY
    dates.forEach((_, index) => {
      const dist = Math.abs(xAt(index) - x)
      if (dist < bestDist) {
        best = index
        bestDist = dist
      }
    })
    setHover(best)
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-56 w-full"
        role="img"
        aria-label={aligned.map((row) => t(row.label)).join(", ")}
        onMouseMove={(event) => nearest(event.clientX, event.currentTarget)}
        onMouseLeave={() => setHover(null)}
      >
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={pad.l} x2={width - pad.r} y1={yAt(tick)} y2={yAt(tick)} stroke="var(--color-line)" />
            <text x={pad.l - 8} y={yAt(tick) + 4} fontSize="11" fill="var(--color-muted)" textAnchor="end">
              {formatValue(tick, tickDigits, integer)}
            </text>
          </g>
        ))}
        {aligned.map((row) => {
          const path = row.values
            .map((value, index) => `${index === 0 ? "M" : "L"}${xAt(index).toFixed(2)},${yAt(value).toFixed(2)}`)
            .join(" ")
          return <path key={row.id} d={path} fill="none" stroke={row.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        })}
        {hover != null ? (
          <line x1={xAt(hover)} x2={xAt(hover)} y1={pad.t} y2={pad.t + innerH} stroke="var(--color-muted)" strokeDasharray="3 3" />
        ) : null}
        {dates.map((date, index) => {
          const last = index === dates.length - 1
          if (!(index % labelEvery === 0 || last)) return null
          // If the last tick would collide with the previous one, keep the last date and drop this mid-tick.
          if (!last && index + labelEvery >= dates.length && dates.length > 2) return null
          const spanYears = dates[0]!.slice(0, 4) !== dates[dates.length - 1]!.slice(0, 4)
          const monthly = dates.length > 2 && dates.every((item) => item.length >= 10 && item.slice(8, 10) === "01")
          const label = monthly ? (spanYears ? date.slice(0, 7) : date.slice(5, 7)) : date.length >= 10 ? date.slice(spanYears ? 0 : 5, 10) : date
          return (
            <text
              key={date}
              x={xAt(index)}
              y={height - 8}
              fontSize="11"
              fill="var(--color-muted)"
              textAnchor={index === 0 ? "start" : last ? "end" : "middle"}
            >
              {label}
            </text>
          )
        })}
      </svg>
      <div className="flex flex-wrap items-center gap-3 px-4 pb-3 text-xs text-ink">
        {aligned.map((row) => (
          <span key={row.id} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: row.color }} />
            {t(row.label)}
          </span>
        ))}
      </div>
      {hover != null ? (
        <div className="pointer-events-none absolute right-4 top-3 rounded-md border border-line bg-card px-2 py-1 text-xs text-ink shadow">
          <div className="text-muted">{dates[hover]}</div>
          {aligned.map((row) => (
            <div key={row.id}>
              {t(row.label)}: {formatValue(row.values[hover] ?? 0, row.digits ?? tickDigits, integer && row.digits == null)}
              {row.unit ? ` ${row.unit}` : ""}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
