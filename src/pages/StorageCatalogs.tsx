import { FormatTime } from "../components/Now.tsx"
import { AccountLink, Crumbs, Empty, ErrorBox, LoadingBlock, Panel, TxLink } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { fetchStorageCatalogOverview } from "../lib/storage.ts"
import { TableScroll } from "../components/ui/table-scroll.tsx"

export default function StorageCatalogs() {
  const { t } = useI18n()
  useTitle("On-chain storage")
  const query = useQuery(() => fetchStorageCatalogOverview(90), [])
  const catalogs = query.data?.catalogs ?? []
  const recent = query.data?.recent ?? []
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "On-chain storage" }]} />
      <h1 className="text-2xl font-semibold">{t("On-chain storage")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Custom operation storage catalogs (account_storage_map) across the network. Built from recent op 35 writes in Elasticsearch when the custom_operations plugin is not queried globally.")}
      </p>
      {query.data?.note ? <p className="mb-3 text-xs text-muted">{t(query.data.note)}</p> : null}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Mini label={t("Catalogs")} value={query.data ? formatInt(catalogs.length) : "—"} />
        <Mini label={t("Recent writes shown")} value={query.data ? formatInt(recent.length) : "—"} />
        <Mini label={t("Source")} value={query.data?.source === "es" ? "Elasticsearch" : "—"} />
      </div>
      <Panel title={t("Catalogs")} className="mb-4">
        {query.loading ? <LoadingBlock lines={4} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !catalogs.length ? <Empty title={t("No storage catalogs in this window.")} body={query.data.note ?? undefined} /> : null}
        {catalogs.length ? (
          <TableScroll>
            <table className="w-full min-w-[640px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Catalog")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Accounts")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Writes")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Last write")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {catalogs.map((row) => (
                  <tr key={row.catalog} className="hover:bg-row">
                    <td className="px-4 py-2.5 font-mono text-xs">{row.catalog || "—"}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.accounts)}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.writes)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">{row.lastWrite ? <FormatTime time={row.lastWrite} /> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : null}
      </Panel>
      <Panel title={t("Recent writes")}>
        {recent.length ? (
          <TableScroll>
            <table className="w-full min-w-[860px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Time")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Catalog")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Action")}</th>
                  <th className="px-4 py-2.5 text-end font-medium">{t("Keys")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Transaction")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recent.map((row, index) => (
                  <tr key={`${row.trxId}-${index}`} className="hover:bg-row">
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">{row.time ? <FormatTime time={row.time} /> : "—"}</td>
                    <td className="px-4 py-2.5"><AccountLink id={row.account} /></td>
                    <td className="px-4 py-2.5 font-mono text-xs">{row.catalog}</td>
                    <td className="px-4 py-2.5">{row.remove ? t("Remove") : t("Write")}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">{formatInt(row.keys)}</td>
                    <td className="px-4 py-2.5">{row.trxId ? <TxLink id={row.trxId} /> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : query.data ? <Empty title={t("No recent writes.")} /> : null}
      </Panel>
    </div>
  )
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  )
}
