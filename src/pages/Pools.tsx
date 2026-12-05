import { Link, useSearchParams } from "react-router-dom"
import { Crumbs, ErrorBox, LoadingBlock, OpTable, Pager, Panel } from "../components/widgets.tsx"
import { estimatePoolTvls, fetchAllPools, fetchPoolFeeWindows, fetchPoolVolumes, fetchRecentOps, poolFeeYield, POOL_LIST_YIELD_DAYS, type Pool, type PoolVolumes } from "../lib/defi.ts"
import { assetSymbol, peekAsset, resolveAssets } from "../lib/directory.ts"
import { compactNumber, compactUsd, formatInt, formatRaw, protocolPercent } from "../lib/format.ts"
import { fetchBtsUsd } from "../lib/usd.ts"
import { linkClass } from "../lib/utils.ts"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"

const PAGE_SIZE = 50

export default function Pools() {
  const { t } = useI18n()
  useTitle("Liquidity pools")
  const [params, setParams] = useSearchParams()
  const page = Math.max(1, Number(params.get("page") || "1") || 1)
  const sortParam = params.get("sort")
  const sort = sortParam === "tvl" || sortParam === "apy" ? sortParam : "swaps"
  const query = useQuery(async () => {
    const [all, recent, quote, volumes, feeWindows] = await Promise.all([
      fetchAllPools(),
      fetchRecentOps([59, 60, 61, 62, 63, 75], 8).catch(() => []),
      fetchBtsUsd().catch(() => ({ price: null, source: "", anchor: null })),
      fetchPoolVolumes().catch(() => null),
      fetchPoolFeeWindows().catch(() => null),
    ])
    const tvls = await estimatePoolTvls(all)
    const precision = (assetId: string) => peekAsset(assetId)?.precision ?? 5
    const yields = new Map<string, { feeBts: number; apr: number }>()
    if (feeWindows) {
      for (const pool of all) {
        const window = feeWindows.get(pool.id)
        const row = window ? poolFeeYield(pool, window, tvls.get(pool.id) ?? null, precision) : null
        if (row) yields.set(pool.id, row)
      }
    }
    const swapsOf = (pool: Pool) => volumes?.byPool.get(pool.id)?.swaps ?? 0
    const byTvl = (a: Pool, b: Pool) => (tvls.get(b.id) ?? -1) - (tvls.get(a.id) ?? -1)
    const apyOf = (pool: Pool) => yields.get(pool.id)?.apr
    const byApy = (a: Pool, b: Pool) => {
      const left = apyOf(a)
      const right = apyOf(b)
      if (left == null && right == null) return byTvl(a, b)
      if (left == null) return 1
      if (right == null) return -1
      return right - left || byTvl(a, b)
    }
    const sorted = [...all].sort(
      sort === "apy" ? byApy : sort === "swaps" && volumes ? (a, b) => swapsOf(b) - swapsOf(a) || byTvl(a, b) : byTvl,
    )
    const slice = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    await resolveAssets(slice.flatMap((pool) => [pool.asset_a, pool.asset_b, pool.share_asset]))
    const tvlBts = [...tvls.values()].reduce<number>((sum, value) => sum + (value ?? 0), 0)
    const priced = [...tvls.values()].filter((value) => value != null).length
    return { total: all.length, slice, recent, tvlBts, priced, tvls, volumes, yields, btsUsd: quote.price ?? Number.NaN }
  }, [page, sort])
  const data = query.data
  const tvlUsd = data && Number.isFinite(data.btsUsd) ? data.tvlBts * data.btsUsd : null

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Liquidity pools" }]} />
      <h1 className="text-2xl font-semibold">{t("Liquidity pools")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("On-chain constant-product pools. Swaps, deposits, and withdrawals are liquidity_pool operations. Estimated TVL doubles the BTS side of pools that pair with BTS; other pools are priced through the deepest BTS pool of their assets.")}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Mini label={t("Pools")} value={data ? String(data.total) : "—"} hint={t("1.19.x objects")} />
        <Mini label={t("Est. TVL")} value={tvlUsd == null ? "—" : compactUsd(tvlUsd)} hint={data ? t("{tvl} BTS · {n} priced pools", { tvl: compactNumber(data.tvlBts), n: data.priced }) : t("Estimate")} />
        <Mini label={t("24h Pool Exchanges")} value={data ? (data.volumes ? formatInt(data.volumes.swaps) : "—") : "—"} hint={t("Last 24 hours, from the operation index")} />
        <Mini label={t("Share assets")} value="1.3.x" hint={t("Pool tokens are user-issued assets")} />
      </div>
      {query.error ? <ErrorBox message={query.error} onRetry={query.reload} /> : null}
      <Panel
        title={t("Pools")}
        className="mb-4"
        extra={
          <label className="flex items-center gap-2 text-xs text-muted">
            {t("Sort by")}
            <select
              value={sort}
              onChange={(event) => {
                const copy = new URLSearchParams(params)
                copy.set("sort", event.target.value)
                copy.set("page", "1")
                setParams(copy)
              }}
              className="h-8 rounded-lg border border-line bg-card px-2 text-xs text-ink"
            >
              <option value="swaps">{t("Swaps (24h)")}</option>
              <option value="tvl">{t("Est. TVL")}</option>
              <option value="apy">{t("Fee APY (7d)")}</option>
            </select>
          </label>
        }
      >
        {query.loading && !data ? <LoadingBlock /> : null}
        <p className="bx-swipe">{t("Swipe sideways to see all columns →").replace(/\s*→\s*$/, "")} <span className="inline-block rtl:rotate-180" aria-hidden="true">→</span></p>
        <div className="bx-scroll overflow-x-auto">
          <table className="w-full min-w-[1240px] text-start text-sm">
            <thead className="whitespace-nowrap bg-canvas text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">{t("Pool")}</th>
                <th className="px-4 py-2.5 font-medium">{t("Asset A")}</th>
                <th className="px-4 py-2.5 font-medium">{t("Asset B")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t("24h volume")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t("Swaps (24h)")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t("Fee APY (7d)")}</th>
                <th className="px-4 py-2.5 font-medium">{t("Share asset")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t("Taker fee")}</th>
                <th className="px-4 py-2.5 text-end font-medium">{t("Est. TVL")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data?.slice.map((pool) => (
                <PoolRow key={pool.id} pool={pool} btsUsd={data.btsUsd} volumes={data.volumes} tvl={data.tvls.get(pool.id) ?? null} yieldRow={data.yields.get(pool.id) ?? null} />
              ))}
            </tbody>
          </table>
        </div>
        <Pager
          page={page}
          hasPrev={page > 1}
          hasNext={Boolean(data && page * PAGE_SIZE < data.total)}
          totalLabel={data ? t("{n} pools", { n: data.total }) : undefined}
          onPage={(next) => {
            const copy = new URLSearchParams(params)
            copy.set("page", String(next))
            setParams(copy)
          }}
        />
      </Panel>
      <p className="mb-4 text-xs text-muted">{t("24h volume adds both directions of every pool swap in the last 24 hours.")} {t("Fee APY (7d) is fee income over the last {n} days ÷ current TVL, annualized with a simple rate, not compounded, and not net of impermanent loss. Pools without a BTS pricing route have no APY.", { n: POOL_LIST_YIELD_DAYS })}</p>
      <Panel title={t("Recent pool operations")}>
        <OpTable rows={data?.recent ?? []} />
      </Panel>
    </div>
  )
}

function PoolRow({ pool, btsUsd, volumes, tvl, yieldRow }: { pool: Pool; btsUsd: number; volumes: PoolVolumes | null; tvl: number | null; yieldRow: { feeBts: number; apr: number } | null }) {
  const { t } = useI18n()
  const a = peekAsset(pool.asset_a)
  const b = peekAsset(pool.asset_b)
  const activity = volumes?.byPool.get(pool.id)
  const volumeOf = (id: string, precision: number, symbol: string) =>
    volumes ? `${formatRaw(Math.round(activity?.raw.get(id) ?? 0), precision)} ${symbol}` : "—"
  const num = "whitespace-nowrap px-4 py-3 text-end tabular-nums"
  return (
    <tr className="hover:bg-row">
      <td className="px-4 py-3">
        <Link to={`/pool/${pool.id}`} className={linkClass}>{assetSymbol(pool.asset_a)}/{assetSymbol(pool.asset_b)}</Link>
        <div className="font-mono text-[11px] text-muted">{pool.id}</div>
      </td>
      <td className="whitespace-nowrap px-4 py-3"><span className="tabular-nums">{formatRaw(pool.balance_a, a?.precision ?? 5)}</span> <Link to={`/asset/${assetSymbol(pool.asset_a)}`} className={linkClass}>{a?.symbol ?? pool.asset_a}</Link></td>
      <td className="whitespace-nowrap px-4 py-3"><span className="tabular-nums">{formatRaw(pool.balance_b, b?.precision ?? 5)}</span> <Link to={`/asset/${assetSymbol(pool.asset_b)}`} className={linkClass}>{b?.symbol ?? pool.asset_b}</Link></td>
      <td className={num}>
        <div>{volumeOf(pool.asset_a, a?.precision ?? 5, a?.symbol ?? pool.asset_a)}</div>
        <div className="text-muted">{volumeOf(pool.asset_b, b?.precision ?? 5, b?.symbol ?? pool.asset_b)}</div>
      </td>
      <td className={num}>{volumes ? formatInt(activity?.swaps ?? 0) : "—"}</td>
      <td className={num}>
        {yieldRow ? `${(yieldRow.apr * 100).toFixed(2)}%` : "—"}
        {yieldRow ? <div className="text-[11px] text-muted">≈ {compactNumber(yieldRow.feeBts)} BTS</div> : null}
      </td>
      <td className="px-4 py-3">
        <Link to={`/asset/${assetSymbol(pool.share_asset)}`} className={linkClass}>{assetSymbol(pool.share_asset)}</Link>
        <div className="text-[11px] text-muted">{t("withdraw {fee}", { fee: protocolPercent(pool.withdrawal_fee_percent) })}</div>
      </td>
      <td className={num}>{protocolPercent(pool.taker_fee_percent)}</td>
      <td className={num}>{tvl == null || !Number.isFinite(btsUsd) ? "—" : compactUsd(tvl * btsUsd)}</td>
    </tr>
  )
}

function Mini({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="truncate text-lg font-semibold">{value}</div>
      {hint ? <div className="truncate text-xs text-muted">{hint}</div> : null}
    </div>
  )
}
