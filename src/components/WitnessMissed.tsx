import { useState } from "react"
import { AccountLink, Empty, ErrorBox, LoadingBlock, Panel } from "./widgets.tsx"
import { useQuery } from "../hooks/useQuery.ts"
import type { WitnessRow } from "../lib/chain.ts"
import { formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { currentNetwork } from "../lib/network.ts"

export type MissedSnapshot = { date: string; time: string; headBlock: number; active: number[]; missed: Record<string, number> }
type MissedFile = { version: 1; updatedAt: string; snapshots: MissedSnapshot[] }

let cached: Promise<MissedSnapshot[]> | null = null

/** Daily total_missed snapshots written by scripts/witness-missed.py (mainnet only). */
export function loadMissedSnapshots(): Promise<MissedSnapshot[]> {
  if (currentNetwork() !== "mainnet") return Promise.resolve([])
  if (!cached) {
    cached = fetch(`${import.meta.env.BASE_URL}data/witness-missed.json`, { cache: "no-cache" })
      .then((response) => {
        if (response.status === 404) return { version: 1, updatedAt: "", snapshots: [] } as MissedFile
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json() as Promise<MissedFile>
      })
      .then((file) => (Array.isArray(file.snapshots) ? file.snapshots : []))
      .catch((error) => {
        cached = null
        throw error
      })
  }
  return cached
}

export function useMissedSnapshots() {
  return useQuery(() => loadMissedSnapshots(), [])
}

/** Snapshot at least `days` before now, or the oldest one there is. */
export function baselineSnapshot(snapshots: MissedSnapshot[], days: number): MissedSnapshot | null {
  if (!snapshots.length) return null
  const cutoff = Date.now() - days * 86400000
  let pick: MissedSnapshot | null = null
  for (const snap of snapshots) if (Date.parse(snap.time) <= cutoff) pick = snap
  return pick ?? snapshots[0]!
}

export function missedSince(snapshot: MissedSnapshot | null, row: WitnessRow): number | null {
  if (!snapshot) return null
  const before = snapshot.missed[row.id.split(".")[2]!]
  return before == null ? null : Math.max(0, row.missed - before)
}

type Bar = { label: string; value: number; title: string }

function bars(snapshots: MissedSnapshot[], rows: WitnessRow[]): Bar[] {
  const out: Bar[] = []
  for (let i = 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1]!
    const cur = snapshots[i]!
    let sum = 0
    for (const [id, value] of Object.entries(cur.missed)) sum += Math.max(0, value - (prev.missed[id] ?? value))
    out.push({ label: cur.date.slice(5), value: sum, title: `${prev.date} → ${cur.date}` })
  }
  const last = snapshots[snapshots.length - 1]
  if (last && rows.length) {
    let sum = 0
    for (const row of rows) {
      const before = last.missed[row.id.split(".")[2]!]
      if (before != null) sum += Math.max(0, row.missed - before)
    }
    out.push({ label: "now", value: sum, title: `${last.date} → now` })
  }
  return out
}

function BarChart({ data }: { data: Bar[] }) {
  const { t } = useI18n()
  const [hover, setHover] = useState<number | null>(null)
  const width = 760
  const height = 200
  const padT = 28
  const padB = 24
  const innerH = height - padT - padB
  const max = Math.max(1, ...data.map((bar) => bar.value))
  const step = width / Math.max(data.length, 1)
  const barW = Math.max(3, Math.min(36, step * 0.7))
  const labelEvery = Math.ceil(data.length / 10)
  const caption = hover == null ? t("Blocks missed by all witnesses, per snapshot interval") : `${data[hover]!.title}: ${formatInt(data[hover]!.value)}`
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-52 w-full" role="img" aria-label={t("Missed blocks trend")} onMouseLeave={() => setHover(null)}>
      <text x={8} y={16} fontSize="12" fill={hover == null ? "var(--color-muted)" : "var(--color-ink)"}>{caption}</text>
      {data.map((bar, index) => {
        const h = (bar.value / max) * innerH
        const x = index * step + (step - barW) / 2
        return (
          <g key={`${bar.label}-${index}`} onMouseEnter={() => setHover(index)}>
            <rect x={index * step} y={padT} width={step} height={innerH} fill="transparent" />
            <rect x={x} y={padT + innerH - h} width={barW} height={Math.max(h, bar.value > 0 ? 1 : 0)} rx="2" fill={hover === index ? "var(--color-link-dark)" : "var(--color-link)"} opacity={bar.label === "now" ? 0.55 : 1} />
            {index % labelEvery === 0 || index === data.length - 1 ? (
              <text x={index * step + step / 2} y={height - 6} textAnchor="middle" fontSize="11" fill="var(--color-muted)">
                {bar.label === "now" ? t("now") : bar.label}
              </text>
            ) : null}
          </g>
        )
      })}
    </svg>
  )
}

export function WitnessMissedTrend({ rows }: { rows: WitnessRow[] }) {
  const { t } = useI18n()
  const query = useMissedSnapshots()
  if (currentNetwork() !== "mainnet") return null
  const snapshots = query.data ?? []
  const data = bars(snapshots, rows)
  const base = baselineSnapshot(snapshots, 7)
  const top = base
    ? rows
        .map((row) => ({ row, since: missedSince(base, row) ?? 0 }))
        .filter((item) => item.since > 0)
        .sort((a, b) => b.since - a.since)
        .slice(0, 8)
    : []
  return (
    <Panel title="Missed blocks trend" className="mb-4">
      {query.loading ? <LoadingBlock lines={3} /> : null}
      {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {query.data && !snapshots.length ? <Empty title="No missed-block snapshots yet." /> : null}
      {snapshots.length ? (
        <div className="grid gap-4 p-4 lg:grid-cols-[2fr_1fr]">
          <div>
            <BarChart data={data} />
            <p className="mt-1 text-xs text-muted">
              {t("From daily snapshots of each witness's total_missed counter (first {first}, latest {last}, UTC dates); the last bar is the live change since the latest snapshot.", {
                first: snapshots[0]!.date,
                last: snapshots[snapshots.length - 1]!.date,
              })}
            </p>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t("Most missed since {date}", { date: base?.date ?? "—" })}</h3>
            {top.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line" data-missed-top="">
                {top.map(({ row, since }) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 truncate"><AccountLink id={row.account} /></span>
                    <span className="font-mono tabular-nums text-danger">+{formatInt(since)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("No witness has missed a block since then.")}</p>
            )}
          </div>
        </div>
      ) : null}
    </Panel>
  )
}
