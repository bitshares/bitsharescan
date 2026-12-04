import { Link, useParams } from "react-router-dom"
import { AccountLink, AmountView, Crumbs, ErrorBox, IdLink, JsonTree, KeyValue, LoadingBlock, OpSummary, Panel, TxLink, TypeBadge } from "../components/widgets.tsx"
import { FormatTime, TimeAgo, TimeHead } from "../components/Now.tsx"
import { VoterList, voterPage } from "../components/VoterList.tsx"
import { VestingDetailRows, type VestingObject } from "../components/VestingDetail.tsx"
import { fetchObject } from "../lib/chain.ts"
import { peekAsset, resolveAccounts, resolveAssets } from "../lib/directory.ts"
import type { Amount } from "../lib/directory.ts"
import { asBig, formatInt, formatRaw, formatStake, toFloat } from "../lib/format.ts"
import { fetchOrderHistory } from "../lib/history.ts"
import { asAmount } from "../lib/ops.ts"
import type { OpView } from "../lib/ops.ts"
import { coreSymbol, networkHasEs } from "../lib/network.ts"
import { linkClass, routeForObject } from "../lib/utils.ts"
import { useQuery, useTitle } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { orderFlagRows } from "../components/OrderFlags.tsx"
import { WitnessKeyHistory } from "../components/WitnessHistory.tsx"

export default function ObjectPage() {
  const { id = "" } = useParams()
  const objectId = decodeURIComponent(id)
  const { t } = useI18n()
  useTitle(objectId)
  const query = useQuery(async () => {
    const value = await fetchObject(objectId)
    if (value && typeof value === "object") {
      const row = value as Record<string, unknown>
      const accounts = [row.witness_account, row.committee_member_account, row.seller, row.owner].filter((item): item is string => typeof item === "string")
      const sell = row.sell_price as { base?: Amount; quote?: Amount } | undefined
      const balance = asAmount(row.balance)
      await Promise.all([
        resolveAccounts(accounts),
        resolveAssets([sell?.base?.asset_id, sell?.quote?.asset_id, balance?.asset_id]),
      ]).catch(() => undefined)
    }
    return value
  }, [objectId])
  const known = routeForObject(objectId)
  const value = query.data
  const isOrder = objectId.startsWith("1.7.")

  return (
    <div>
      <Crumbs items={[{ label: "Home", to: "/" }, { label: objectId }]} />
      <h1 className="mb-4 font-mono text-2xl font-semibold">{objectId}</h1>
      {known !== `/object/${objectId}` ? (
        <p className="mb-4 text-sm">
          <Link className={linkClass} to={known}>{t("Open the dedicated page")}</Link>
        </p>
      ) : null}
      {query.loading ? <LoadingBlock /> : null}
      {query.error ? <ErrorBox message={query.error} onRetry={query.reload} /> : null}
      {!query.loading && value == null && !query.error ? (
        isOrder ? (
          <div className="mb-4 rounded-xl border border-line bg-canvas px-4 py-3 text-sm text-muted">
            {t("This limit order is no longer on the chain: it was filled, canceled, or expired. Its history from the operation index is below.")}
          </div>
        ) : (
          <ErrorBox message={t("That object id does not exist.")} />
        )
      ) : null}
      {value && typeof value === "object" ? <ObjectBody id={objectId} value={value as Record<string, unknown>} /> : null}
      {isOrder && !query.loading && !query.error ? <OrderLifecycle orderId={objectId} live={value && typeof value === "object" ? (value as Record<string, unknown>) : null} /> : null}
    </div>
  )
}

function urlValue(value: unknown) {
  return typeof value === "string" && /^https?:\/\//i.test(value) ? <a className={linkClass} href={value} target="_blank" rel="noreferrer">{value}</a> : typeof value === "string" && value ? value : "—"
}

function ObjectBody({ id, value }: { id: string; value: Record<string, unknown> }) {
  const { t } = useI18n()
  if (typeof value.witness_account === "string") {
    return (
      <>
        <Panel title="Witness" className="mb-4">
          <KeyValue rows={[
            { label: "Account", value: <AccountLink id={value.witness_account} /> },
            { label: "Votes", value: `${formatStake(value.total_votes as string | number)} ${coreSymbol()}` },
            { label: "Vote id", hint: "The id accounts put in their vote list to vote for this witness.", value: <span className="font-mono text-xs" dir="ltr">{String(value.vote_id ?? "—")}</span> },
            { label: "Missed", value: String(value.total_missed ?? "—") },
            { label: "Last confirmed block", value: typeof value.last_confirmed_block_num === "number" && value.last_confirmed_block_num > 0 ? <Link className={linkClass} to={`/block/${value.last_confirmed_block_num}`}>{formatInt(value.last_confirmed_block_num)}</Link> : "—" },
            { label: "Last slot", hint: "The absolute slot number of the last block this witness produced.", value: value.last_aslot == null ? "—" : formatInt(value.last_aslot as number) },
            { label: "Pay vesting balance", hint: "The vesting balance (1.13.x) that collects this witness's block pay until it is withdrawn.", value: typeof value.pay_vb === "string" && value.pay_vb ? <Link className={`${linkClass} font-mono text-[13px]`} to={`/object/${value.pay_vb}`}>{value.pay_vb}</Link> : "—" },
            { label: "Signing key", value: <span className="font-mono text-xs">{String(value.signing_key ?? "")}</span> },
            { label: "URL", value: urlValue(value.url) },
          ]} />
        </Panel>
        {networkHasEs() ? <WitnessKeyHistory witnessId={id} /> : null}
        <VoterPanel voteId={String(value.vote_id ?? "")} title={t("Voters")} />
      </>
    )
  }
  if (typeof value.committee_member_account === "string") {
    return (
      <>
        <Panel title="Committee member" className="mb-4">
          <KeyValue rows={[
            { label: "Account", value: <AccountLink id={value.committee_member_account} /> },
            { label: "Votes", value: `${formatStake(value.total_votes as string | number)} ${coreSymbol()}` },
            { label: "Vote id", hint: "The id accounts put in their vote list to vote for this committee member.", value: <span className="font-mono text-xs" dir="ltr">{String(value.vote_id ?? "—")}</span> },
            { label: "URL", value: urlValue(value.url) },
          ]} />
        </Panel>
        <VoterPanel voteId={String(value.vote_id ?? "")} title={t("Voters")} />
      </>
    )
  }
  if (typeof value.worker_account === "string" && "daily_pay" in value) {
    return (
      <Panel title="Worker">
        <KeyValue rows={[
          { label: "Name", value: String(value.name ?? "") },
          { label: "Account", value: <AccountLink id={value.worker_account} /> },
          { label: "Daily pay", value: `${formatRaw(value.daily_pay as string | number, 5)} ${coreSymbol()}` },
          { label: "Votes for", value: `${formatStake(value.total_votes_for as string | number)} ${coreSymbol()}` },
          { label: "Votes against", value: `${formatStake(value.total_votes_against as string | number)} ${coreSymbol()}` },
        ]} />
      </Panel>
    )
  }
  if (typeof value.seller === "string" && value.sell_price) {
    const sell = value.sell_price as { base?: Amount; quote?: Amount }
    const forSale = sell.base ? { amount: value.for_sale as string | number, asset_id: sell.base.asset_id } : null
    return (
      <Panel title="Limit order" className="mb-4">
        <KeyValue rows={[
          { label: "Seller", value: <AccountLink id={value.seller} /> },
          { label: "For sale", value: forSale ? <AmountView value={forSale} /> : String(value.for_sale ?? "") },
          { label: "Price", value: orderPrice(sell) },
          { label: "Expiration", value: typeof value.expiration === "string" ? <FormatTime time={value.expiration} /> : "—" },
          ...orderFlagRows(value, t),
        ]} />
        <details className="border-t border-line px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium text-link">{t("Decoded object")}</summary>
          <div className="mt-3 font-mono text-xs"><JsonTree value={value} /></div>
        </details>
      </Panel>
    )
  }
  if (typeof value.owner === "string" && asAmount(value.balance) && Array.isArray(value.policy)) {
    return (
      <Panel title="Vesting balance">
        <KeyValue rows={VestingDetailRows({ row: value as unknown as VestingObject, withOwner: true })} />
        <details className="border-t border-line px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium text-link">{t("Decoded object")}</summary>
          <div className="mt-3 font-mono text-xs"><JsonTree value={value} /></div>
        </details>
      </Panel>
    )
  }
  return (
    <Panel title={id}>
      <div className="px-4 py-4 font-mono text-xs"><JsonTree value={value} /></div>
    </Panel>
  )
}

function VoterPanel({ voteId, title }: { voteId: string; title: string }) {
  const { t } = useI18n()
  const voters = useQuery(() => voterPage(voteId), [voteId])
  if (!networkHasEs()) return null
  return (
    <div className="mb-4">
      <VoterList title={title} voters={voters.data} loading={voters.loading} error={voters.error} />
      <p className="mt-2 text-xs text-muted">{t("Accounts that list this vote id in their own votes, from the account index (up to 50 shown). Votes from accounts that proxy to someone else do not count on chain.")}</p>
    </div>
  )
}

function orderPrice(sell: { base?: Amount; quote?: Amount }) {
  if (!sell.base || !sell.quote) return "—"
  const base = toFloat(sell.base.amount, peekAsset(sell.base.asset_id)?.precision ?? 0)
  const quote = toFloat(sell.quote.amount, peekAsset(sell.quote.asset_id)?.precision ?? 0)
  if (!(base > 0)) return "—"
  return (
    <span dir="ltr">
      {(quote / base).toLocaleString("en-US", { maximumFractionDigits: 8 })}{" "}
      <span className="text-xs text-muted">{peekAsset(sell.quote.asset_id)?.symbol ?? sell.quote.asset_id}/{peekAsset(sell.base.asset_id)?.symbol ?? sell.base.asset_id}</span>
    </span>
  )
}

type Lifecycle = {
  create?: OpView
  fills: OpView[]
  updates: OpView[]
  cancel?: OpView
  paid: Map<string, bigint>
  received: Map<string, bigint>
  fees: Map<string, bigint>
}

function lifecycleOf(ops: OpView[]): Lifecycle {
  const out: Lifecycle = { fills: [], updates: [], paid: new Map(), received: new Map(), fees: new Map() }
  const add = (map: Map<string, bigint>, amount: Amount | null) => {
    if (amount) map.set(amount.asset_id, (map.get(amount.asset_id) ?? 0n) + asBig(amount.amount))
  }
  for (const op of ops) {
    if (op.type === 1) out.create = op
    else if (op.type === 4) {
      out.fills.push(op)
      add(out.paid, asAmount(op.body.pays))
      add(out.received, asAmount(op.body.receives))
      add(out.fees, asAmount(op.body.fee))
    } else if (op.type === 77) out.updates.push(op)
    else if (op.type === 2) out.cancel = op
  }
  return out
}

function amountsOf(map: Map<string, bigint>): Amount[] {
  return [...map.entries()].filter(([, v]) => v !== 0n).map(([asset_id, amount]) => ({ asset_id, amount }))
}

function Amounts({ rows }: { rows: Amount[] }) {
  if (!rows.length) return <>—</>
  return (
    <span className="inline-flex flex-wrap gap-x-3">
      {rows.map((row) => <AmountView key={row.asset_id} value={row} />)}
    </span>
  )
}

function OrderLifecycle({ orderId, live }: { orderId: string; live: Record<string, unknown> | null }) {
  const { t } = useI18n()
  const query = useQuery(() => fetchOrderHistory(orderId), [orderId])
  if (!networkHasEs()) return null
  const ops = query.data ?? []
  const life = lifecycleOf(ops)
  const createBody = life.create?.body ?? {}
  const sold = asAmount(createBody.amount_to_sell)
  const minimum = asAmount(createBody.min_to_receive)
  const refund = life.cancel ? asAmount(life.cancel.result?.data) : null
  let status: string
  if (live) status = life.fills.length ? t("Open · partially filled") : t("Open")
  else if (life.cancel) status = life.cancel.virtual ? t("Canceled by the chain (expired or too small to fill)") : t("Canceled by the seller")
  else if (life.fills.length) status = t("Filled")
  else status = life.create ? t("Closed") : "—"
  return (
    <>
      <Panel title="Order history" className="mb-4">
        {query.loading && !query.data ? <LoadingBlock lines={4} /> : null}
        {query.error ? <div className="p-4"><ErrorBox message={query.error} onRetry={query.reload} /></div> : null}
        {query.data && !ops.length ? <p className="px-4 py-6 text-sm text-muted">{t("No operations for this order in the operation index.")}</p> : null}
        {ops.length ? (
          <KeyValue rows={[
            { label: "Status", value: status },
            { label: "Seller", value: <AccountLink id={typeof createBody.seller === "string" ? createBody.seller : life.fills[0]?.body.account_id as string | undefined} /> },
            {
              label: "Created",
              value: life.create ? (
                <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                  <FormatTime time={life.create.time} />
                  <Link className={linkClass} to={`/block/${life.create.blockNum}`}>#{formatInt(life.create.blockNum)}</Link>
                  <TxLink id={life.create.trxId} />
                </span>
              ) : t("Not in the operation index"),
            },
            { label: "Amount to sell", value: <AmountView value={sold} /> },
            { label: "Minimum to receive", value: <AmountView value={minimum} /> },
            ...(createBody.expiration ? [{ label: "Expiration", value: <FormatTime time={String(createBody.expiration)} /> }] : []),
            { label: "Fills", value: formatInt(life.fills.length) },
            { label: "Total sold", hint: "Sum of what this order paid in its fills.", value: <Amounts rows={amountsOf(life.paid)} /> },
            { label: "Total received", hint: "Sum of what this order received in its fills, before market fees.", value: <Amounts rows={amountsOf(life.received)} /> },
            { label: "Market fees", value: <Amounts rows={amountsOf(life.fees)} /> },
            ...(life.updates.length ? [{ label: "Updates", value: formatInt(life.updates.length) }] : []),
            ...(life.cancel
              ? [{
                  label: "Closed",
                  value: (
                    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                      <FormatTime time={life.cancel.time} />
                      <Link className={linkClass} to={`/block/${life.cancel.blockNum}`}>#{formatInt(life.cancel.blockNum)}</Link>
                      {life.cancel.trxId ? <TxLink id={life.cancel.trxId} /> : null}
                    </span>
                  ),
                }, { label: "Refunded", value: <AmountView value={refund} /> }]
              : []),
          ]} />
        ) : null}
      </Panel>
      {ops.length ? (
        <Panel title="Order events" className="mb-4">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-start text-sm">
              <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium"><TimeHead /></th>
                  <th className="px-4 py-2.5 font-medium">{t("Type")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Block")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Txn")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Summary")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ops.map((op) => (
                  <tr key={op.key} className="align-top">
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted"><TimeAgo time={op.time} /></td>
                    <td className="px-4 py-2.5"><TypeBadge type={op.type} virtual={op.virtual} orderId={op.body.order_id} /></td>
                    <td className="px-4 py-2.5"><Link className={linkClass} to={`/block/${op.blockNum}`}>{formatInt(op.blockNum)}</Link></td>
                    <td className="px-4 py-2.5">{op.trxId ? <TxLink id={op.trxId} /> : op.opId ? <IdLink id={op.opId} /> : "—"}</td>
                    <td className="px-4 py-2.5"><OpSummary op={op} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ops.length >= 300 ? <p className="border-t border-line px-4 py-3 text-xs text-muted">{t("Showing the first {n} events.", { n: 300 })}</p> : null}
        </Panel>
      ) : null}
    </>
  )
}
