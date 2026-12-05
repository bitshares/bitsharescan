import { useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { Crumbs, Empty, ErrorBox, LineChart, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchIssuerIncome, fetchIssuerOpCounts } from "../lib/issuerIncome.ts"
import { coreSymbol } from "../lib/network.ts"

export default function IssuerIncome() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const asset = params.get("asset") || "CNY"
  const [draft, setDraft] = useState(asset)
  useTitle("Issuer income")
  const series = useQuery(() => fetchIssuerIncome(asset, 90), [asset])
  const network = useQuery(() => fetchIssuerOpCounts(90), [])
  const chart = useMemo(() => {
    const points = series.data?.points ?? []
    return {
      issued: points.map((row) => ({ date: row.date, value: row.issued })),
      reserved: points.map((row) => ({ date: row.date, value: row.reserved })),
      fees: points.map((row) => ({ date: row.date, value: row.feesClaimed })),
    }
  }, [series.data])
  const netChart = useMemo(() => {
    const points = network.data ?? []
    return {
      issue: points.map((row) => ({ date: row.date, value: row.issue })),
      reserve: points.map((row) => ({ date: row.date, value: row.reserve })),
      claim: points.map((row) => ({ date: row.date, value: row.claim })),
    }
  }, [network.data])

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Assets", to: "/assets" }, { label: "Issuer income" }]} />
      <h1 className="text-2xl font-semibold">{t("Issuer income")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Supply changes from asset_issue / asset_reserve and market fees claimed by issuers (asset_claim_fees), from Elasticsearch. Fee pool and accumulated fees are live chain values.")}
      </p>
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const copy = new URLSearchParams(params)
          copy.set("asset", draft.trim() || "CNY")
          setParams(copy)
        }}
      >
        <label className="text-sm">
          <span className="mb-1 block text-xs text-muted">{t("Asset")}</span>
          <input value={draft} onChange={(event) => setDraft(event.target.value)} className="h-9 rounded-lg border border-line bg-card px-3 font-mono text-sm" />
        </label>
        <button type="submit" className="h-9 rounded-lg bg-link px-3 text-sm font-medium text-white">{t("Load")}</button>
      </form>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label={t("Current supply")} value={series.data ? series.data.currentSupply.toLocaleString(undefined, { maximumFractionDigits: series.data.precision }) : "—"} hint={series.data?.symbol} />
        <Mini label={t("Accumulated fees")} value={series.data ? series.data.accumulatedFees.toLocaleString(undefined, { maximumFractionDigits: series.data.precision }) : "—"} hint={series.data?.symbol} />
        <Mini label={t("Fee pool")} value={series.data ? `${series.data.feePool.toLocaleString(undefined, { maximumFractionDigits: 5 })} ${coreSymbol()}` : "—"} />
        <Mini label={t("Window")} value={t("90 days")} hint={t("UTC daily buckets")} />
      </div>
      {series.data?.note ? <p className="mb-3 text-xs text-muted">{t(series.data.note)}</p> : null}

      <Panel title={t("{asset} issue / reserve / fees claimed", { asset: series.data?.symbol ?? asset })} className="mb-4">
        {series.loading ? <LoadingBlock lines={4} /> : null}
        {series.error ? <div className="p-4"><ErrorBox message={series.error} onRetry={series.reload} /></div> : null}
        {series.data && !series.data.points.length ? <Empty title={t("No indexed issue, reserve or fee-claim activity in this window.")} /> : null}
        {series.data?.points.length ? (
          <div className="grid gap-4 p-4 lg:grid-cols-3">
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Issued")}</div>
              <LineChart points={chart.issued} unit={series.data.symbol} />
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Reserved")}</div>
              <LineChart points={chart.reserved} unit={series.data.symbol} />
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Fees claimed")}</div>
              <LineChart points={chart.fees} unit={series.data.symbol} />
            </div>
          </div>
        ) : null}
      </Panel>

      <Panel title={t("Network-wide operation counts")}>
        {network.loading ? <LoadingBlock lines={3} /> : null}
        {network.error ? <div className="p-4"><ErrorBox message={network.error} onRetry={network.reload} /></div> : null}
        {network.data?.length ? (
          <div className="grid gap-4 p-4 lg:grid-cols-3">
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Issue ops")}</div>
              <LineChart points={netChart.issue} unit="ops" />
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Reserve ops")}</div>
              <LineChart points={netChart.reserve} unit="ops" />
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-muted">{t("Claim-fee ops")}</div>
              <LineChart points={netChart.claim} unit="ops" />
            </div>
          </div>
        ) : null}
      </Panel>
    </div>
  )
}

function Mini({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold tabular-nums">{value}</div>
      {hint ? <div className="truncate text-xs text-muted">{hint}</div> : null}
    </div>
  )
}
