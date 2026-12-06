import { FormatTime } from "../components/Now.tsx"
import { AccountLink, Crumbs, Empty, ErrorBox, IdLink, LoadingBlock, Panel } from "../components/widgets.tsx"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import {
  describeRestriction,
  fetchAllCustomAuthorities,
  isAuthorityActive,
  opTypeLabel,
  restrictionList,
  summarizeAuthority,
} from "../lib/customAuthority.ts"
import { formatInt } from "../lib/format.ts"
import { useI18n } from "../lib/i18n.tsx"
import { TableScroll } from "../components/ui/table-scroll.tsx"

export default function CustomAuthorities() {
  const { t } = useI18n()
  useTitle("Custom authorities")
  const query = useQuery(() => fetchAllCustomAuthorities(), [])
  const rows = query.data ?? []
  const active = rows.filter((row) => isAuthorityActive(row))
  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: "Custom authorities" }]} />
      <h1 className="text-2xl font-semibold">{t("Custom authorities")}</h1>
      <p className="mb-4 mt-1 max-w-3xl text-sm text-muted">
        {t("Limited active keys (1.17.x) that may sign only specific operations, optionally with argument restrictions. Mainnet has historically created very few of these.")}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Mini label={t("Live objects")} value={query.data ? formatInt(rows.length) : "—"} />
        <Mini label={t("Active now")} value={query.data ? formatInt(active.length) : "—"} />
        <Mini label={t("Disabled or expired")} value={query.data ? formatInt(rows.length - active.length) : "—"} />
      </div>
      <Panel title={t("Custom authorities")}>
        {query.loading ? <LoadingBlock lines={4} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !rows.length ? <Empty title={t("No custom authorities on chain.")} body={t("Objects appear after custom_authority_create (op 54).")} /> : null}
        {rows.length ? (
          <TableScroll>
            <table className="w-full min-w-[960px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Object")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Account")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Operation")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Restrictions")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Valid")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((row) => {
                  const list = restrictionList(row)
                  const ok = isAuthorityActive(row)
                  return (
                    <tr key={row.id} className="hover:bg-row align-top">
                      <td className="px-4 py-2.5"><IdLink id={row.id} /></td>
                      <td className="px-4 py-2.5"><AccountLink id={row.account} /></td>
                      <td className="px-4 py-2.5">{t(opTypeLabel(Number(row.operation_type)))}<div className="text-xs text-muted">#{row.operation_type}</div></td>
                      <td className="px-4 py-2.5 text-xs">
                        {list.length ? list.map((item, index) => <div key={index}>{describeRestriction(Number(row.operation_type), item)}</div>) : <span className="text-muted">{t("None")}</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-muted text-xs">
                        <div><FormatTime time={row.valid_from} /></div>
                        <div>→ <FormatTime time={row.valid_to} /></div>
                      </td>
                      <td className="px-4 py-2.5">
                        {ok ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-success">{t("Active")}</span>
                          : <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-muted">{row.enabled ? t("Expired") : t("Disabled")}</span>}
                        <div className="mt-1 text-[11px] text-muted">{summarizeAuthority(row)}</div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableScroll>
        ) : null}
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
