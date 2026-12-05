import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { AccountLink, Empty, ErrorBox, LoadingBlock } from "./widgets.tsx"
import { FormatTime } from "./Now.tsx"
import {
  fetchAccountDeals,
  fetchAccountFunds,
  fetchAccountHtlcs,
  fetchAccountOffers,
  fetchAccountPools,
  fetchAccountTickets,
  fetchAccountWithdrawPermissions,
  lockInfo,
  type Htlc,
  poolTvlBts,
} from "../lib/defi.ts"
import { fetchAccountCustomAuthorities, isAuthorityActive, summarizeAuthority } from "../lib/customAuthority.ts"
import { assetSymbol, peekAsset, resolveAccounts, resolveAssets } from "../lib/directory.ts"
import { feeRatePercent, formatDuration, formatInt, formatRaw, protocolPercent } from "../lib/format.ts"
import type { Amount } from "../lib/directory.ts"
import { linkClass } from "../lib/utils.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"
import { opLabel } from "../lib/ops.ts"
import { vestingClaimable, vestingPolicyLabel, vestingTypeLabel, type VestingObject } from "./VestingDetail.tsx"

type Vesting = VestingObject

export type AccountProposal = {
  id: string
  expiration_time?: string
  review_period_time?: string
  proposer?: string
  proposed_transaction?: { operations?: Array<[number, Record<string, unknown>]> }
  required_active_approvals?: string[]
  available_active_approvals?: string[]
  required_owner_approvals?: string[]
  available_owner_approvals?: string[]
  available_key_approvals?: string[]
}

export type SettleOrder = {
  id: string
  owner?: string
  balance?: Amount
  settlement_date?: string
}

type CallOrder = {
  id?: string
  // get_full_accounts returns plain integers here; the assets are in call_price.
  collateral?: Amount | string | number
  debt?: Amount | string | number
  call_price?: { base?: { asset_id?: string }; quote?: { asset_id?: string } }
}

function callAmount(value: CallOrder["collateral"], assetId: string | undefined): Amount | null {
  if (value == null) return null
  if (typeof value === "object") return value
  return assetId ? { amount: value, asset_id: assetId } : null
}

export function AccountPositions({
  accountId,
  vesting,
  callOrders,
  proposals = [],
  settleOrders = [],
}: {
  accountId: string
  vesting: Vesting[]
  callOrders: CallOrder[]
  proposals?: AccountProposal[]
  settleOrders?: SettleOrder[]
}) {
  const { t } = useI18n()
  const query = useQuery(async () => {
    const [pools, offers, deals, funds, tickets, htlcs, permissions, authorities] = await Promise.all([
      fetchAccountPools(accountId),
      fetchAccountOffers(accountId),
      fetchAccountDeals(accountId),
      fetchAccountFunds(accountId),
      fetchAccountTickets(accountId),
      fetchAccountHtlcs(accountId),
      fetchAccountWithdrawPermissions(accountId),
      fetchAccountCustomAuthorities(accountId).catch(() => []),
    ])
    await Promise.all([
      resolveAssets([
        ...callOrders.flatMap((row) => [row.call_price?.base?.asset_id, row.call_price?.quote?.asset_id]),
        ...settleOrders.map((row) => row.balance?.asset_id),
        ...vesting.map((row) => row.balance?.asset_id),
      ]),
      resolveAccounts(proposals.flatMap((row) => [row.proposer, ...(row.required_active_approvals ?? []), ...(row.required_owner_approvals ?? [])])),
    ])
    return { pools, offers, deals, funds, tickets, htlcs, permissions, authorities }
  }, [accountId, callOrders.map((row) => row.id).join(","), settleOrders.map((row) => row.id).join(","), proposals.map((row) => row.id).join(",")])
  const data = query.data

  return (
    <div className="space-y-6 px-4 pb-4">
      {query.loading ? <LoadingBlock lines={4} /> : null}
      {query.error ? <ErrorBox message={query.error} onRetry={query.reload} /> : null}
      {data ? (
        <>
          <Section title={t("Liquidity pools")} empty={!data.pools.length} emptyText={t("This account has not created a liquidity pool.")}>
            <SimpleTable
              headers={[t("Pool"), t("Pair"), t("Balances"), t("Fee")]}
              rows={data.pools.map((pool) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/pool/${pool.id}`}>{pool.id}</Link>,
                `${assetSymbol(pool.asset_a)}/${assetSymbol(pool.asset_b)}`,
                `${formatRaw(pool.balance_a, peekAsset(pool.asset_a)?.precision ?? 5)} / ${formatRaw(pool.balance_b, peekAsset(pool.asset_b)?.precision ?? 5)}`,
                poolTvlBts(pool) == null ? protocolPercent(pool.taker_fee_percent) : `${protocolPercent(pool.taker_fee_percent)} taker`,
              ])}
            />
          </Section>
          <Section title={t("Credit offers")} empty={!data.offers.length} emptyText={t("No credit offers from this account.")}>
            <SimpleTable
              headers={[t("Offer"), t("Available"), t("Rate"), t("Status")]}
              rows={data.offers.map((offer) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/credit-offer/${offer.id}`}>{offer.id}</Link>,
                `${formatRaw(offer.current_balance, peekAsset(offer.asset_type)?.precision ?? 5)} ${assetSymbol(offer.asset_type)}`,
                feeRatePercent(offer.fee_rate),
                offer.enabled ? t("Enabled") : t("Disabled"),
              ])}
            />
          </Section>
          <Section title={t("Credit deals")} empty={!data.deals.length} emptyText={t("No open deals as borrower or lender.")}>
            <SimpleTable
              headers={[t("Deal"), t("Role"), t("Counterparty"), t("Debt")]}
              rows={data.deals.map((deal) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/credit-deal/${deal.id}`}>{deal.id}</Link>,
                t(deal.role),
                <AccountLink key="who" id={deal.role === "Lender" ? deal.borrower : deal.offer_owner} />,
                `${formatRaw(deal.debt_amount, peekAsset(deal.debt_asset)?.precision ?? 5)} ${assetSymbol(deal.debt_asset)}`,
              ])}
            />
          </Section>
          <Section title={t("Flash-loan funds")} empty={!data.funds.length} emptyText={t("No SameT funds owned by this account.")}>
            <SimpleTable
              headers={[t("Fund"), t("Balance"), t("Fee")]}
              rows={data.funds.map((fund) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/samet/${fund.id}`}>{fund.id}</Link>,
                `${formatRaw(fund.balance, peekAsset(fund.asset_type)?.precision ?? 5)} ${assetSymbol(fund.asset_type)}`,
                feeRatePercent(fund.fee_rate),
              ])}
            />
          </Section>
          <Section title={t("Locked tickets")} empty={!data.tickets.length} emptyText={t("No voting tickets.")}>
            <SimpleTable
              headers={[t("Ticket"), t("Amount"), t("Lock"), t("Voting power")]}
              rows={data.tickets.map((ticket) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/ticket/${ticket.id}`}>{ticket.id}</Link>,
                `${formatRaw(ticket.amount?.amount, peekAsset(ticket.amount?.asset_id)?.precision ?? 5)} ${peekAsset(ticket.amount?.asset_id)?.symbol ?? "BTS"}`,
                lockInfo(ticket.current_type).label,
                `${formatRaw(ticket.value, 5)} · ${lockInfo(ticket.current_type).power}`,
              ])}
            />
          </Section>
          <Section title={t("Vesting balances")} empty={!vesting.length} emptyText={t("No vesting balances.")}>
            <SimpleTable
              headers={[t("Balance"), t("Vesting type"), t("Amount"), t("Policy"), t("Claimable now"), t("Coin-seconds earned"), t("Start claim")]}
              rows={vesting.map((row) => {
                const precision = peekAsset(row.balance?.asset_id)?.precision ?? 5
                const symbol = assetSymbol(row.balance?.asset_id)
                const claim = vestingClaimable(row)
                const data = row.policy?.[0] === 1 ? row.policy[1] : null
                const start = data?.start_claim && Date.parse(`${data.start_claim}Z`) > 0 ? data.start_claim : null
                return [
                  <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/object/${row.id}`}>{row.id}</Link>,
                  vestingTypeLabel(row.balance_type),
                  `${formatRaw(row.balance?.amount, precision)} ${symbol}`,
                  vestingPolicyLabel(row.policy),
                  claim == null ? "—" : `${formatRaw(claim, precision)} ${symbol}`,
                  data ? <span key="cs" className="font-mono text-xs" dir="ltr">{formatInt(data.coin_seconds_earned ?? 0)}</span> : "—",
                  start ? <FormatTime key="start" time={start} /> : t("Any time"),
                ]
              })}
            />
            <p className="mt-2 text-xs text-muted">{t("Claimable now")}: {t("Estimated from the vesting policy and the browser clock; the chain updates coin-seconds only when the balance changes.")}</p>
          </Section>
          <Section title={t("Pending proposals")} empty={!proposals.length} emptyText={t("No pending proposals that involve this account.")}>
            <SimpleTable
              headers={[t("Proposal"), t("Proposer"), t("Operations"), t("Approvals"), t("Review period"), t("Expires")]}
              rows={proposals.map((row) => {
                const ops = row.proposed_transaction?.operations ?? []
                const required = (row.required_active_approvals?.length ?? 0) + (row.required_owner_approvals?.length ?? 0)
                const available = (row.available_active_approvals?.length ?? 0) + (row.available_owner_approvals?.length ?? 0) + (row.available_key_approvals?.length ?? 0)
                return [
                  <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/proposal/${row.id}`}>{row.id}</Link>,
                  <AccountLink key="who" id={row.proposer} />,
                  ops.length ? [...new Set(ops.map((op) => opLabel(op[0])))].join(", ") : "—",
                  t("{available} given · {required} required", { available, required }),
                  row.review_period_time ? <FormatTime key="review" time={row.review_period_time} /> : "—",
                  row.expiration_time ? <FormatTime key="exp" time={row.expiration_time} /> : "—",
                ]
              })}
            />
          </Section>
          <Section title={t("Force settlements")} empty={!settleOrders.length} emptyText={t("No pending force-settlement orders.")}>
            <SimpleTable
              headers={[t("Order"), t("Amount"), t("Settles at")]}
              rows={settleOrders.map((row) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/object/${row.id}`}>{row.id}</Link>,
                `${formatRaw(row.balance?.amount, peekAsset(row.balance?.asset_id)?.precision ?? 5)} ${assetSymbol(row.balance?.asset_id)}`,
                row.settlement_date ? <FormatTime key="date" time={row.settlement_date} /> : "—",
              ])}
            />
          </Section>
          <Section title={t("HTLCs")} empty={!data.htlcs.length} emptyText={t("No open HTLCs from or to this account.")}>
            <SimpleTable
              headers={[t("HTLC"), t("From"), t("To"), t("Amount"), t("Hash lock"), t("Expires")]}
              rows={data.htlcs.map((htlc) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/object/${htlc.id}`}>{htlc.id}</Link>,
                <AccountLink key="from" id={htlc.transfer?.from} />,
                <AccountLink key="to" id={htlc.transfer?.to} />,
                `${formatRaw(htlc.transfer?.amount, peekAsset(htlc.transfer?.asset_id)?.precision ?? 5)} ${assetSymbol(htlc.transfer?.asset_id)}`,
                htlcHash(htlc.conditions?.hash_lock),
                htlc.conditions?.time_lock?.expiration ? <FormatTime key="exp" time={htlc.conditions.time_lock.expiration} /> : "—",
              ])}
            />
          </Section>
          <Section title={t("Custom authorities")} empty={!data.authorities.length} emptyText={t("No custom authorities for this account.")}>
            <SimpleTable
              headers={[t("Authority"), t("Operation"), t("Summary"), t("Status")]}
              rows={data.authorities.map((row) => [
                <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/object/${row.id}`}>{row.id}</Link>,
                `#${row.operation_type}`,
                summarizeAuthority(row),
                isAuthorityActive(row) ? t("Active") : (row.enabled ? t("Expired") : t("Disabled")),
              ])}
            />
          </Section>
          <Section title={t("Withdraw permissions")} empty={!data.permissions.length} emptyText={t("No withdraw permissions given or received by this account.")}>
            <SimpleTable
              headers={[t("Permission"), t("Giver"), t("Recipient"), t("Limit per period"), t("Claimed this period"), t("Period"), t("Expires")]}
              rows={data.permissions.map((perm) => {
                const precision = peekAsset(perm.withdrawal_limit?.asset_id)?.precision ?? 5
                const symbol = assetSymbol(perm.withdrawal_limit?.asset_id)
                return [
                  <Link key="id" className={`${linkClass} font-mono text-xs`} to={`/object/${perm.id}`}>{perm.id}</Link>,
                  <AccountLink key="giver" id={perm.withdraw_from_account} />,
                  <AccountLink key="recipient" id={perm.authorized_account} />,
                  `${formatRaw(perm.withdrawal_limit?.amount, precision)} ${symbol}`,
                  `${formatRaw(perm.claimed_this_period ?? 0, precision)} ${symbol}`,
                  perm.withdrawal_period_sec ? formatDuration(perm.withdrawal_period_sec) : "—",
                  perm.expiration ? <FormatTime key="exp" time={perm.expiration} /> : "—",
                ]
              })}
            />
          </Section>
          <Section title={t("Margin positions")} empty={!callOrders.length} emptyText={t("No call orders. The chain does not publish a global margin index.")}>
            <SimpleTable
              headers={[t("Position"), t("Collateral"), t("Debt")]}
              rows={callOrders.map((row) => {
                const collateral = callAmount(row.collateral, row.call_price?.base?.asset_id)
                const debt = callAmount(row.debt, row.call_price?.quote?.asset_id)
                return [
                  <span key="id" className="font-mono text-xs">{row.id ?? "—"}</span>,
                  collateral ? `${formatRaw(collateral.amount, peekAsset(collateral.asset_id)?.precision ?? 5)} ${assetSymbol(collateral.asset_id)}` : "—",
                  debt ? `${formatRaw(debt.amount, peekAsset(debt.asset_id)?.precision ?? 5)} ${assetSymbol(debt.asset_id)}` : "—",
                ]
              })}
            />
          </Section>
        </>
      ) : null}
    </div>
  )
}

const HASH_NAMES: Record<number, string> = { 0: "RIPEMD160", 1: "SHA1", 2: "SHA256", 3: "HASH160" }

function htlcHash(lock: NonNullable<Htlc["conditions"]>["hash_lock"]): ReactNode {
  const hash = lock?.preimage_hash
  if (!hash) return "—"
  const hex = hash[1] ?? ""
  return (
    <span title={hex}>
      {HASH_NAMES[hash[0]] ?? `#${hash[0]}`}
      <span className="ms-1 font-mono text-xs text-muted">{hex.length > 16 ? `${hex.slice(0, 8)}…${hex.slice(-6)}` : hex}</span>
    </span>
  )
}

function Section({ title, empty, emptyText, children }: { title: string; empty: boolean; emptyText: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {empty ? <Empty title={emptyText} /> : children}
    </section>
  )
}

function SimpleTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full min-w-[640px] text-start text-sm">
        <thead className="bg-canvas text-[11px] uppercase tracking-wide text-muted">
          <tr>
            {headers.map((header) => (
              <th key={header} className="px-3 py-2 font-medium">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-3 py-2.5">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
