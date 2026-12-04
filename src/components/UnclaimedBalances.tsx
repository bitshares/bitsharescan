import { Link } from "react-router-dom"
import { AssetLink, ErrorBox, KeyValue, LoadingBlock } from "./widgets.tsx"
import { FormatTime } from "./Now.tsx"
import { resolveAssets, peekAsset } from "../lib/directory.ts"
import { asBig, formatInt, formatRaw } from "../lib/format.ts"
import { currentNetwork } from "../lib/network.ts"
import { linkClass } from "../lib/utils.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"

type Snapshot = {
  generatedAt: string
  finishedAt: string
  headBlock: number
  headTime: string
  scannedFrom: string
  scannedTo: string
  maxId: string
  objects: number
  core: { count: number; amount: string; currentSupply: string; vesting: number; partlyClaimed: number }
  vesting: number
  partlyClaimed: number
  distribution: Array<{ min: number; max: number | null; count: number; amount: string }>
  assets: Array<{ asset_id: string; count: number; amount: string }>
  top: Array<{ id: string; owner: string; amount: string; vesting: boolean; lastClaim: string | null }>
}

async function loadSnapshot(): Promise<Snapshot | null> {
  if (currentNetwork() !== "mainnet") return null
  const response = await fetch(`${import.meta.env.BASE_URL}data/unclaimed-balances.json`)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = (await response.json()) as Snapshot
  await resolveAssets(data.assets.slice(0, 12).map((row) => row.asset_id)).catch(() => undefined)
  return data
}

const TOP_SHOWN = 20

/** Network-page section: unclaimed balance objects (1.15.x) from a static snapshot made by scripts/unclaimed-balances.py. */
export function UnclaimedBalances() {
  const { t } = useI18n()
  const query = useQuery(loadSnapshot, [])
  const data = query.data
  if (!query.loading && !query.error && !data) return null
  const share = data ? Number((asBig(data.core.amount) * 1000000n) / (asBig(data.core.currentSupply) || 1n)) / 10000 : 0
  return (
    <div data-unclaimed-snapshot="">
      <p className="border-b border-line px-4 py-3 text-xs text-muted">
        {t("Balance objects (1.15.x) hold funds for an address instead of an account, mostly genesis allocations that were never claimed with balance_claim (operation 37). The node cannot list them, so this is a snapshot that reads every id in order; it is not live.")}
      </p>
      {query.loading ? <LoadingBlock lines={4} /> : null}
      {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {data ? (
        <>
          <KeyValue rows={[
            { label: "Snapshot time", value: <span className="inline-flex flex-wrap items-center gap-x-2"><FormatTime time={data.generatedAt.replace(/Z$/, "")} /><span className="text-xs text-muted">{t("block {n}", { n: formatInt(data.headBlock) })}</span></span> },
            { label: "Range read", value: <span className="font-mono text-xs">{data.scannedFrom} – {data.scannedTo} · {t("highest {id}", { id: data.maxId })}</span> },
            { label: "Balance objects", value: formatInt(data.objects) },
            { label: "Unclaimed BTS", value: <span><span className="font-mono">{formatRaw(data.core.amount, 5)} BTS</span> <span className="text-xs text-muted">{t("{n} objects", { n: formatInt(data.core.count) })}</span></span> },
            { label: "Share of current supply", hint: "Unclaimed BTS divided by the BTS current supply (2.3.0) read at the same time. Unclaimed balances are already counted in the supply.", value: `${share.toFixed(2)}% · ${formatRaw(data.core.currentSupply, 5)} BTS` },
            { label: "With a vesting policy", value: formatInt(data.vesting) },
            { label: "Partly claimed", hint: "Objects whose last claim date is set: some was claimed and the rest is still waiting.", value: formatInt(data.partlyClaimed) },
          ]} />
          <div className="grid gap-0 border-t border-line lg:grid-cols-2">
            <div className="min-w-0 lg:border-e lg:border-line">
              <h3 className="px-4 pb-2 pt-3 text-sm font-semibold">{t("BTS objects by size")}</h3>
              <table className="w-full text-sm">
                <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-4 py-2 text-start font-medium">{t("Balance")}</th>
                    <th className="px-4 py-2 text-end font-medium">{t("Objects")}</th>
                    <th className="px-4 py-2 text-end font-medium">BTS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.distribution.map((row) => (
                    <tr key={row.min}>
                      <td className="px-4 py-2 font-mono text-xs">{row.max == null ? `≥ ${formatInt(row.min)}` : `${formatInt(row.min)} – ${formatInt(row.max)}`}</td>
                      <td className="px-4 py-2 text-end font-mono text-xs">{formatInt(row.count)}</td>
                      <td className="px-4 py-2 text-end font-mono text-xs">{formatRaw(row.amount, 5)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3 className="border-t border-line px-4 pb-2 pt-3 text-sm font-semibold">{t("Other assets")}</h3>
              <ul className="divide-y divide-line pb-2">
                {data.assets.filter((row) => row.asset_id !== "1.3.0").slice(0, 8).map((row) => (
                  <li key={row.asset_id} className="flex items-center justify-between gap-3 px-4 py-1.5 text-xs">
                    <AssetLink id={row.asset_id} />
                    <span className="font-mono">{formatRaw(row.amount, peekAsset(row.asset_id)?.precision ?? 0)} <span className="text-muted">· {t("{n} objects", { n: formatInt(row.count) })}</span></span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="min-w-0 border-t border-line lg:border-t-0">
              <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3">
                <h3 className="text-sm font-semibold">{t("Largest unclaimed BTS balances")}</h3>
                <Link to="/unclaimed-balances" className={`${linkClass} shrink-0 text-xs`}>{t("View all")}</Link>
              </div>
              <ol className="divide-y divide-line">
                {data.top.slice(0, TOP_SHOWN).map((row, index) => (
                  <li key={row.id} className="flex min-w-0 items-center gap-3 px-4 py-1.5 text-xs">
                    <span className="w-5 shrink-0 text-end text-muted">{index + 1}</span>
                    <Link to={`/object/${row.id}`} className={`${linkClass} shrink-0 font-mono`}>{row.id}</Link>
                    <span className="min-w-0 flex-1 truncate font-mono text-muted" title={row.owner}>{row.owner}</span>
                    <span className="shrink-0 font-mono">{formatRaw(row.amount, 5)}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-muted">{t("Made with scripts/unclaimed-balances.py; amounts change only when someone claims, so the snapshot ages slowly. Open an object for its live state.")}</p>
        </>
      ) : null}
    </div>
  )
}
