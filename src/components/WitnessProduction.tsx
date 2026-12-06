import { Link } from "react-router-dom"
import { AccountLink, Empty, ErrorBox, LoadingBlock, Panel } from "./widgets.tsx"
import { fetchWitnessProduction } from "../lib/chain.ts"
import { formatInt } from "../lib/format.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { linkClass } from "../lib/utils.ts"
import { TableScroll } from "./ui/table-scroll.tsx"

const LOOKBACK = 1050

/** Who produced the last N blocks, counted from get_block_header_batch. */
export function WitnessProduction() {
  const { t } = useI18n()
  const query = useQuery(() => fetchWitnessProduction(LOOKBACK), [])
  const data = query.data
  return (
    <Panel title={t("Recent block production")} className="mb-4">
      <p className="border-b border-line px-4 py-3 text-xs text-muted">
        {t("Blocks signed in the last {n} slots (#{from}–#{to}), counted from light headers via get_block_header_batch{extra}.", {
          n: formatInt(LOOKBACK),
          from: data ? formatInt(data.from) : "…",
          to: data ? formatInt(data.to) : "…",
          extra: data ? ` · ${data.elapsedMs} ms · ${data.method}` : "",
        })}
      </p>
      {query.loading && !data ? <LoadingBlock lines={4} /> : null}
      {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
      {data && !data.rows.length ? <Empty title="No headers returned." /> : null}
      {data?.rows.length ? (
        <TableScroll>
          <table className="w-full min-w-[520px] text-start text-sm" data-witness-production="">
            <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">#</th>
                <th className="px-4 py-2.5 font-medium">{t("Witness")}</th>
                <th className="px-4 py-2.5 font-medium">{t("Blocks")}</th>
                <th className="px-4 py-2.5 font-medium">{t("Share")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.rows.map((row, index) => (
                <tr key={row.witness} className="hover:bg-row">
                  <td className="px-4 py-2.5 text-muted">{index + 1}</td>
                  <td className="px-4 py-2.5">
                    {row.account ? <AccountLink id={row.account} /> : row.name}
                    <span className="ms-2 font-mono text-xs text-muted">
                      <Link className={linkClass} to={`/object/${row.witness}`}>{row.witness}</Link>
                    </span>
                  </td>
                  <td className="px-4 py-2.5 tabular-nums">{formatInt(row.blocks)}</td>
                  <td className="px-4 py-2.5 tabular-nums">{(row.share * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : null}
    </Panel>
  )
}
