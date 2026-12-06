import { CopyLinkButton } from "../components/PageTools.tsx"
import { useEffect, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { Crumbs, ErrorBox, LoadingBlock, Pager, Panel } from "../components/widgets.tsx"
import { AssetFilterBar, AssetSearchResults } from "../components/AssetSearch.tsx"
import { SmartAssetRiskTable } from "../components/SmartAssetRisk.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx"
import { hasAssetFilters, parseAssetFilters } from "../lib/assetSearch.ts"
import { fetchCounts, listAssets } from "../lib/chain.ts"
import { assetTitle, peekAsset } from "../lib/directory.ts"
import { formatInt, formatRaw } from "../lib/format.ts"
import { db } from "../lib/node.ts"
import { linkClass } from "../lib/utils.ts"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { TableScroll } from "../components/ui/table-scroll.tsx"

const PAGE_SIZE = 50

export default function Assets() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const view = params.get("view") === "risk" ? "risk" : params.get("view") === "new" ? "new" : "list"
  useTitle(view === "risk" ? "Smart asset risk" : view === "new" ? "New assets" : "Assets")
  const filters = parseAssetFilters(params, view === "new" ? "newest" : "symbol")
  // Default view keeps the node's alphabetical list; any search, filter or date sort switches to the ES index.
  const searching = view !== "risk" && (view === "new" || hasAssetFilters(filters))
  const page = Math.max(1, Number(params.get("page") || "1") || 1)
  const [cursorStack, setCursorStack] = useState<string[]>([""])
  const start = cursorStack[page - 1] ?? ""
  const counts = useQuery(() => fetchCounts(), [])
  const query = useQuery(async () => {
    if (view === "risk" || searching) return null
    const rows = await listAssets(start, PAGE_SIZE + (start ? 2 : 1))
    const sliced = start && rows[0]?.symbol === start ? rows.slice(1) : rows
    const pageRows = sliced.slice(0, PAGE_SIZE)
    const dynIds = pageRows.map((row) => peekAsset(row.id)?.dynamic_asset_data_id).filter((id): id is string => !!id)
    const dyn = dynIds.length
      ? await db<Array<{ id: string; current_supply?: string | number } | null>>("get_objects", [dynIds])
      : []
    const supply = new Map(dyn.filter((row): row is NonNullable<typeof row> => !!row).map((row) => [row.id, row.current_supply ?? 0]))
    return { rows: pageRows, next: pageRows.at(-1)?.symbol ?? "", supply, hasMore: sliced.length > PAGE_SIZE }
  }, [start, view, searching])

  function setView(next: string) {
    const copy = new URLSearchParams()
    if (next === "risk" || next === "new") copy.set("view", next)
    setCursorStack([""])
    setParams(copy)
  }

  useEffect(() => {
    if (view === "risk" || !params.has("asset")) return
    const copy = new URLSearchParams(params)
    copy.delete("asset")
    setParams(copy, { replace: true })
  }, [view, params, setParams])

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets" }]} />
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-semibold">{t(view === "risk" ? "Smart asset risk" : "Assets")}</h1>
        <CopyLinkButton iconOnly />
      </div>
      <p className="mb-4 mt-1 text-sm text-muted">
        {view === "risk"
          ? t("Margin positions across smart assets, closest to the margin-call line first. Distance is the collateral ratio minus that position's MCR.")
          : view === "new"
            ? t("Recently created assets, newest first. Use the filters to narrow by type, flags or issuer.")
            : counts.data ? t("{n} user-issued and smart assets, listed by symbol.", { n: formatInt(counts.data.assets) }) : t("User-issued and smart assets.")}
      </p>
      <Panel>
        <Tabs value={view} onValueChange={setView}>
          <TabsList className="px-2">
            <TabsTrigger value="list">{t("Assets")}</TabsTrigger>
            <TabsTrigger value="new">{t("New assets")}</TabsTrigger>
            <TabsTrigger value="risk">{t("Smart asset risk")}</TabsTrigger>
            <Link to="/smartcoins" className="ms-auto shrink-0 self-center px-3 text-sm text-link hover:underline">{t("Smartcoins & prediction markets")} →</Link>
          </TabsList>
          <TabsContent value="new" className="pt-0">
            {view === "new" ? <><AssetFilterBar filters={filters} /><AssetSearchResults filters={filters} /></> : null}
          </TabsContent>
          <TabsContent value="list" className="pt-0">
            <AssetFilterBar filters={filters} />
            {searching ? <AssetSearchResults filters={filters} /> : <>
            {query.loading && !query.data ? <LoadingBlock /> : null}
            {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
            <TableScroll>
              <table className="w-full min-w-[720px] text-start text-sm">
                <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">{t("Symbol")}</th>
                    <th className="px-4 py-2.5 font-medium">{t("Description")}</th>
                    <th className="px-4 py-2.5 font-medium">{t("Issuer")}</th>
                    <th className="px-4 py-2.5 font-medium">{t("Supply")}</th>
                    <th className="px-4 py-2.5 font-medium">{t("Precision")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {query.data?.rows.map((row) => {
                    const asset = peekAsset(row.id) ?? row
                    const dynId = asset.dynamic_asset_data_id
                    return (
                      <tr key={row.id} className="hover:bg-row">
                        <td className="px-4 py-3">
                          <Link to={`/asset/${asset.symbol}`} className={linkClass}>{asset.symbol}</Link>
                          <div className="font-mono text-[11px] text-muted">{asset.id}</div>
                        </td>
                        <td className="max-w-xs truncate px-4 py-3 text-muted">{assetTitle(asset) || "—"}</td>
                        <td className="px-4 py-3 font-mono text-xs text-muted">{asset.issuer}</td>
                        <td className="px-4 py-3">{formatRaw(query.data?.supply.get(dynId) ?? 0, asset.precision)}</td>
                        <td className="px-4 py-3">{asset.precision}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableScroll>
            <Pager
              page={page}
              hasPrev={page > 1}
              hasNext={Boolean(query.data?.hasMore)}
              onPage={(next) => {
                setCursorStack((stack) => {
                  const copy = stack.slice(0, page)
                  if (next > page && query.data?.next) copy[next - 1] = query.data.rows.at(-1)?.symbol ?? query.data.next
                  return copy
                })
                const copy = new URLSearchParams(params)
                copy.set("page", String(next))
                copy.delete("view")
                setParams(copy)
              }}
            />
            </>}
          </TabsContent>
          <TabsContent value="risk" className="pt-0">
            <SmartAssetRiskTable />
          </TabsContent>
        </Tabs>
      </Panel>
    </div>
  )
}
