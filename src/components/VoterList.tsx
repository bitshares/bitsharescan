import { AccountLink, ErrorBox, LoadingBlock, Panel } from "./widgets.tsx"
import { esSearch, esTotal, objectIndex } from "../lib/es.ts"
import { useI18n } from "../lib/i18n.tsx"
import { localeTag } from "../lib/locale.ts"

/** Accounts whose own vote list holds `voteId`, from the account object index (direct votes only, not proxied ones). */
export async function voterPage(voteId: string): Promise<{ rows: Array<{ id: string; name: string }>; total: number }> {
  if (!voteId) return { rows: [], total: 0 }
  const data = await esSearch<{ id?: string; name?: string }>(objectIndex("account"), {
    size: 50,
    _source: ["id", "name"],
    query: { term: { "options.votes.keyword": voteId } },
  })
  return {
    total: esTotal(data).value,
    rows: (data.hits?.hits ?? []).map((hit) => ({ id: hit._source?.id || hit._id || "", name: hit._source?.name || hit._source?.id || "" })).filter((row) => row.id),
  }
}

export function VoterList({ title, voters, loading, error }: { title: string; voters?: { rows: Array<{ id: string; name: string }>; total: number } | null; loading: boolean; error: string | null }) {
  const { t } = useI18n()
  return (
    <Panel title={title}>
      {loading && !voters ? <LoadingBlock lines={3} /> : null}
      {error ? <div className="p-4"><ErrorBox message={error} /></div> : null}
      {voters && !voters.rows.length ? <p className="px-4 py-6 text-sm text-muted">{t("No voters in the account index.")}</p> : null}
      {voters?.rows.length ? (
        <>
          <p className="px-4 pt-3 text-xs text-muted">{t("{n} accounts", { n: voters.total.toLocaleString(localeTag()) })}</p>
          <ul className="divide-y divide-line">
            {voters.rows.map((voter) => (
              <li key={voter.id} className="min-w-0 px-4 py-2 text-sm"><AccountLink id={voter.name || voter.id} /></li>
            ))}
          </ul>
        </>
      ) : null}
    </Panel>
  )
}

