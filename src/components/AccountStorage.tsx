import { AssetLink, Empty, ErrorBox, JsonTree, LoadingBlock, TxLink } from "./widgets.tsx"
import { fetchAccountStorage, fetchLastWrites, storageDisplayValue, storageRowKey, type StorageRow } from "../lib/storage.ts"
import { resolveAssets } from "../lib/directory.ts"
import { formatInt } from "../lib/format.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { TableScroll } from "./ui/table-scroll.tsx"

type GridArgs = { grid_n?: unknown; base?: unknown; quote?: unknown; order_amount?: unknown; min_price?: unknown; max_price?: unknown }

function gridArgs(row: StorageRow): GridArgs | null {
  if (!row.catalog.includes("grid_bots")) return null
  const value = row.value as { args?: GridArgs } | null
  return value && typeof value === "object" && value.args && typeof value.args === "object" ? value.args : null
}

function GridSummary({ args }: { args: GridArgs }) {
  const { t } = useI18n()
  const base = typeof args.base === "string" ? args.base : ""
  const quote = typeof args.quote === "string" ? args.quote : ""
  return (
    <p className="mb-2 flex flex-wrap items-center gap-1.5 text-sm text-ink">
      <span className="rounded-full bg-chip px-2 py-0.5 text-xs font-medium text-link">{t("Grid bot")}</span>
      {args.grid_n != null ? <span>{t("{n} grid levels", { n: String(args.grid_n) })}</span> : null}
      {base && quote ? (
        <span className="inline-flex items-center gap-1">· <AssetLink id={base} /> / <AssetLink id={quote} /></span>
      ) : null}
    </p>
  )
}

function StorageValue({ row }: { row: StorageRow }) {
  const { t } = useI18n()
  const shown = storageDisplayValue(row.value)
  const grid = gridArgs({ ...row, value: shown.value })
  return (
    <div className="min-w-0">
      {grid ? <GridSummary args={grid} /> : null}
      {shown.json ? (
        <div className="max-h-96 overflow-auto rounded-lg border border-line bg-canvas px-3 py-2 text-xs">
          <JsonTree value={shown.value} />
        </div>
      ) : shown.value == null ? (
        <span className="text-muted">{t("Empty value")}</span>
      ) : (
        <span className="break-all font-mono text-xs">{String(shown.value)}</span>
      )}
    </div>
  )
}

/** Key/value rows the account wrote with custom operations, as kept by the node's custom_operations plugin. */
export function AccountStorage({ accountId }: { accountId: string }) {
  const { t } = useI18n()
  const query = useQuery(async () => {
    const data = await fetchAccountStorage(accountId)
    const assets = data.rows.flatMap((row) => {
      const args = gridArgs(row)
      return args ? [args.base, args.quote].filter((id): id is string => typeof id === "string") : []
    })
    if (assets.length) await resolveAssets(assets).catch(() => undefined)
    return data
  }, [accountId])
  const data = query.data
  const rowIds = data?.rows.map((row) => row.id).join(",") ?? ""
  const writes = useQuery(async () => ({ sig: rowIds, map: data?.rows.length ? await fetchLastWrites(accountId, data.rows) : new Map<string, string>() }), [accountId, rowIds])
  // The query state lags one render behind a change of rows; only trust a result made for these rows.
  const lastWrites = writes.data?.sig === rowIds ? writes.data.map : null
  return (
    <div data-account-storage="">
      <p className="border-b border-line px-4 py-3 text-xs text-muted">
        {t("Current key/value data this account stored on chain with custom operations, as indexed by the node's custom_operations plugin (get_storage_info). Each row is a 7.0.x object.")}
        {data?.rows.length ? ` ${t("{n} entries in {c} catalogs", { n: formatInt(data.rows.length), c: formatInt(data.catalogs.length) })}` : ""}
        {data?.redacted ? ` ${t("{n} values that look like private keys are hidden.", { n: formatInt(data.redacted) })}` : ""}
      </p>
      {query.loading && !data ? <LoadingBlock lines={4} /> : null}
      {query.error ? <div className="p-4"><ErrorBox message={t("This node does not answer custom_operations.get_storage_info: {error}", { error: query.error })} onRetry={query.reload} /></div> : null}
      {data && !data.rows.length ? <Empty title="No on-chain storage" body="This account has no key/value data in the custom_operations plugin." /> : null}
      {data?.catalogs.map((group) => (
        <section key={group.catalog} className="border-b border-line last:border-b-0">
          <h3 className="flex flex-wrap items-center gap-2 bg-canvas px-4 py-2.5 text-sm font-semibold">
            <span className="text-muted">{t("Catalog")}</span>
            <span className="break-all font-mono">{group.catalog || "—"}</span>
            <span className="text-xs font-normal text-muted">{t("{n} entries", { n: formatInt(group.rows.length) })}</span>
          </h3>
          <TableScroll>
            <table className="w-full min-w-[820px] text-start text-sm">
              <thead className="text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="w-28 px-4 py-2 font-medium">{t("Object")}</th>
                  <th className="w-56 px-4 py-2 font-medium">{t("Storage key")}</th>
                  <th className="px-4 py-2 font-medium">{t("Stored value")}</th>
                  <th className="w-44 px-4 py-2 font-medium" title={t("The transaction that last wrote this value. It may not be the one that first created the entry.")}>{t("Last written in")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line align-top">
                {group.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2.5 font-mono text-xs text-muted">{row.id}</td>
                    <td className="break-all px-4 py-2.5 font-mono text-xs">{row.key}</td>
                    <td className="px-4 py-2.5"><StorageValue row={row} /></td>
                    <td className="px-4 py-2.5">
                      {!lastWrites && !writes.error ? (
                        <span className="text-muted">…</span>
                      ) : lastWrites?.get(storageRowKey(row.catalog, row.key)) ? (
                        <TxLink id={lastWrites.get(storageRowKey(row.catalog, row.key))} />
                      ) : (
                        <span className="text-muted" data-last-write="none">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </section>
      ))}
    </div>
  )
}
