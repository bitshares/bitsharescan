import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { AccountLink, Empty, ErrorBox, LoadingBlock } from "./widgets.tsx"
import { formatCallPrice, formatCollateralRatio, fetchSmartAssetRisk } from "../lib/assetRisk.ts"
import type { RiskPosition } from "../lib/assetRisk.ts"
import { formatRaw } from "../lib/format.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "./ui/table-scroll.tsx"

type SortKey = "asset" | "debt" | "collateral" | "ratio" | "mcr" | "distance" | "call"
type Sort = { key: SortKey; dir: "asc" | "desc" }

export function SmartAssetRiskTable() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const query = useQuery(() => fetchSmartAssetRisk(), [])
  const [sort, setSort] = useState<Sort>({ key: "distance", dir: "asc" })
  const assetParam = (params.get("asset") ?? "").trim()

  function toggle(key: SortKey) {
    setSort((current) => current.key === key
      ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
      : { key, dir: key === "debt" || key === "collateral" ? "desc" : "asc" })
  }

  function setAsset(value: string) {
    const copy = new URLSearchParams(params)
    copy.set("view", "risk")
    if (value) copy.set("asset", value)
    else copy.delete("asset")
    setParams(copy)
  }

  if (query.loading && !query.data) return <LoadingBlock lines={8} />
  if (query.error && !query.data) return <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div>
  const data = query.data
  if (!data) return null
  const assets = uniqueAssetSymbols(data.rows)
  const selected = matchAssetSymbol(assetParam, data.rows)
  const visible = selected
    ? data.rows.filter((row) => row.assetSymbol === selected)
    : assetParam
      ? []
      : data.rows
  const rows = [...visible].sort((a, b) => compareRisk(a, b, sort))
  const selectValue = selected ?? (assetParam ? assetParam : "")
  const failedSymbols = selected
    ? data.failedSymbols.filter((symbol) => symbol.toUpperCase() === selected.toUpperCase())
    : assetParam
      ? data.failedSymbols.filter((symbol) => symbol.toUpperCase() === assetParam.toUpperCase())
      : data.failedSymbols
  const truncatedSymbols = selected
    ? data.truncatedSymbols.filter((symbol) => symbol.toUpperCase() === selected.toUpperCase())
    : assetParam
      ? data.truncatedSymbols.filter((symbol) => symbol.toUpperCase() === assetParam.toUpperCase())
      : data.truncatedSymbols
  const countText = selected
    ? (visible.length
      ? t("{n} margin positions for {asset}.", { n: visible.length, asset: selected })
      : t("No margin positions."))
    : assetParam
      ? t("No margin positions.")
      : data.rows.length
        ? t("{n} margin positions across {assets} smart assets.", { n: data.rows.length, assets: data.assetsWithPositions })
        : t("No margin positions.")

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="space-y-2 text-sm text-muted">
          <p>{countText}</p>
          {failedSymbols.length ? (
            <p>{t("Could not load positions for {n} smart assets.", { n: failedSymbols.length })} {failedSymbols.slice(0, 8).join(", ")}{failedSymbols.length > 8 ? "…" : ""}</p>
          ) : null}
          {truncatedSymbols.length ? (
            <p>{t("Some assets have more than 300 positions; only the first 300 per asset are included.")} {truncatedSymbols.join(", ")}</p>
          ) : null}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t("Asset")}</span>
          <select
            value={selectValue}
            aria-label={t("Asset")}
            onChange={(event) => setAsset(event.target.value)}
            className="h-9 rounded-lg border border-line bg-card px-2 text-sm text-ink"
          >
            <option value="">{t("All assets")}</option>
            {assets.map((symbol) => (
              <option key={symbol} value={symbol}>{symbol}</option>
            ))}
            {selectValue && !assets.some((symbol) => symbol.toUpperCase() === selectValue.toUpperCase()) ? (
              <option value={selectValue}>{selectValue}</option>
            ) : null}
          </select>
        </label>
      </div>
      {!rows.length ? <Empty title={t("No margin positions.")} /> : (
        <TableScroll>
          <table className="w-full min-w-[1100px] text-start text-sm">
            <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <SortHead label={t("Smart asset")} active={sort.key === "asset"} dir={sort.dir} align="left" onClick={() => toggle("asset")} />
                <th className="px-4 py-2 font-medium">{t("Account")}</th>
                <SortHead label={t("Debt")} active={sort.key === "debt"} dir={sort.dir} align="right" onClick={() => toggle("debt")} />
                <SortHead label={t("Collateral")} active={sort.key === "collateral"} dir={sort.dir} align="right" onClick={() => toggle("collateral")} />
                <SortHead label={t("Collateral ratio")} active={sort.key === "ratio"} dir={sort.dir} align="right" onClick={() => toggle("ratio")} />
                <SortHead label={t("MCR")} active={sort.key === "mcr"} dir={sort.dir} align="right" onClick={() => toggle("mcr")} />
                <SortHead label={t("Distance to margin-call line")} active={sort.key === "distance"} dir={sort.dir} align="right" onClick={() => toggle("distance")} />
                <SortHead label={t("Call price")} active={sort.key === "call"} dir={sort.dir} align="left" onClick={() => toggle("call")} />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id} className="hover:bg-row">
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/asset/${row.assetSymbol}`} className={linkClass}>{row.assetSymbol}</Link>
                      {row.globallySettled ? <span className="whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-danger">{t("Global settlement")}</span> : null}
                      {row.individuallySettled ? <span className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">{t("Individual settlement")}</span> : null}
                    </div>
                  </td>
                  <td className="px-4 py-2"><AccountLink id={row.borrower} /></td>
                  <td className="px-4 py-2 text-end font-mono tabular-nums">{formatRaw(row.debt, row.assetPrecision)} {row.assetSymbol}</td>
                  <td className="px-4 py-2 text-end font-mono tabular-nums">{formatRaw(row.collateral, row.collateralPrecision)} {row.collateralSymbol}</td>
                  <td className="px-4 py-2 text-end font-mono tabular-nums whitespace-nowrap">{formatCollateralRatio(row.ratio)}</td>
                  <td className="px-4 py-2 text-end font-mono tabular-nums whitespace-nowrap">{formatCollateralRatio(row.mcr)}</td>
                  <td className={`px-4 py-2 text-end font-mono tabular-nums whitespace-nowrap ${distanceClass(row.distance)}`}>{formatDistance(row.distance, t)}</td>
                  <td className="px-4 py-2">{formatCallPrice(row.callPrice, row.collateralSymbol, row.assetSymbol)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </div>
  )
}

function uniqueAssetSymbols(rows: RiskPosition[]): string[] {
  const seen = new Set<string>()
  const symbols: string[] = []
  for (const row of rows) {
    if (seen.has(row.assetSymbol)) continue
    seen.add(row.assetSymbol)
    symbols.push(row.assetSymbol)
  }
  return symbols.sort((a, b) => a.localeCompare(b))
}

function matchAssetSymbol(raw: string, rows: RiskPosition[]): string | null {
  if (!raw) return null
  const needle = raw.trim()
  const row = rows.find((item) => item.assetSymbol.toUpperCase() === needle.toUpperCase() || item.assetId === needle)
  return row?.assetSymbol ?? null
}

function formatDistance(distance: number | null, t: (text: string) => string): string {
  if (distance == null || !Number.isFinite(distance)) return "—"
  const points = distance * 100
  return `${points.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: "always" })} ${t("pp")}`
}

function distanceClass(distance: number | null): string {
  if (distance == null || !Number.isFinite(distance)) return ""
  if (distance <= 0) return "text-danger"
  return ""
}

function compareRisk(a: RiskPosition, b: RiskPosition, sort: Sort): number {
  const dir = sort.dir === "asc" ? 1 : -1
  if (sort.key === "asset") return a.assetSymbol.localeCompare(b.assetSymbol) * dir || a.id.localeCompare(b.id)
  if (sort.key === "debt" || sort.key === "collateral") {
    const av = Number(sort.key === "debt" ? a.debt : a.collateral)
    const bv = Number(sort.key === "debt" ? b.debt : b.collateral)
    const an = Number.isFinite(av) ? av : 0
    const bn = Number.isFinite(bv) ? bv : 0
    return (an - bn) * dir
  }
  const av = sort.key === "ratio" ? a.ratio : sort.key === "mcr" ? a.mcr : sort.key === "call" ? a.callPrice : a.distance
  const bv = sort.key === "ratio" ? b.ratio : sort.key === "mcr" ? b.mcr : sort.key === "call" ? b.callPrice : b.distance
  if (av == null && bv == null) return a.assetSymbol.localeCompare(b.assetSymbol)
  if (av == null) return 1
  if (bv == null) return -1
  if (av !== bv) return (av - bv) * dir
  return a.assetSymbol.localeCompare(b.assetSymbol)
}

function SortHead({ label, active, dir, align, onClick }: { label: string; active: boolean; dir: "asc" | "desc"; align: "left" | "right"; onClick: () => void }) {
  return (
    <th className={`px-4 py-2 font-medium ${align === "right" ? "text-end" : ""}`}>
      <button type="button" onClick={onClick} className={`inline-flex w-full items-center gap-1 uppercase tracking-wide ${align === "right" ? "justify-end" : ""}`}>
        {label}
        <span className={active ? "text-link" : "text-transparent"} aria-hidden>{dir === "asc" ? "↑" : "↓"}</span>
      </button>
    </th>
  )
}

