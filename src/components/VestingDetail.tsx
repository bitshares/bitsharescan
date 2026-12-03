import type { ReactNode } from "react"
import { AccountLink, AmountView } from "./widgets.tsx"
import { FormatTime } from "./Now.tsx"
import type { Amount } from "../lib/directory.ts"
import { asBig, formatDuration, formatInt, isNeverTime, parseChainTime } from "../lib/format.ts"
import { translate } from "../lib/i18n.tsx"

export type VestingPolicyData = {
  vesting_seconds?: number
  start_claim?: string
  coin_seconds_earned?: string | number
  coin_seconds_earned_last_update?: string
  begin_timestamp?: string
  vesting_cliff_seconds?: number
  vesting_duration_seconds?: number
  begin_balance?: string | number
}

export type VestingObject = {
  id: string
  owner?: string
  balance?: Amount
  policy?: [number, VestingPolicyData]
  balance_type?: string
}

const TYPE_LABELS: Record<string, string> = {
  unspecified: "Unspecified",
  cashback: "Cashback",
  worker: "Worker pay",
  witness: "Witness pay",
  market_fee_sharing: "Market fee sharing",
}

export function vestingTypeLabel(type: string | undefined): string {
  if (!type) return "—"
  return translate(TYPE_LABELS[type] ?? type.replaceAll("_", " "))
}

export function vestingPolicyLabel(policy: VestingObject["policy"]): string {
  if (!policy) return "—"
  const [which, data] = policy
  if (which === 2) return translate("Instant")
  if (which === 0) {
    const duration = data?.vesting_duration_seconds
    return duration ? `${translate("Linear")} · ${formatDuration(duration)}` : translate("Linear")
  }
  const seconds = data?.vesting_seconds
  const name = which === 1 ? translate("CDD") : `${which}`
  return seconds ? `${name} · ${formatDuration(seconds)}` : name
}

/**
 * Amount that can be withdrawn now, following the chain's vesting policies. The node only
 * updates coin-seconds when the balance changes, so this projects them forward to the
 * browser clock; it is an estimate.
 */
export function vestingClaimable(row: VestingObject, now = Date.now()): bigint | null {
  const balance = asBig(row.balance?.amount)
  const policy = row.policy
  if (!policy) return null
  const [which, data] = policy
  if (which === 2) return balance
  if (which === 1) {
    const start = parseChainTime(data.start_claim)
    if (Number.isFinite(start) && now < start) return 0n
    const vesting = BigInt(Math.max(0, Math.trunc(data.vesting_seconds ?? 0)))
    if (vesting === 0n) return balance
    const updated = parseChainTime(data.coin_seconds_earned_last_update)
    const elapsed = Number.isFinite(updated) ? BigInt(Math.max(0, Math.floor((now - updated) / 1000))) : 0n
    let earned = asBig(data.coin_seconds_earned) + balance * elapsed
    const cap = balance * vesting
    if (earned > cap) earned = cap
    const claim = earned / vesting
    return claim > balance ? balance : claim
  }
  if (which === 0) {
    const begin = parseChainTime(data.begin_timestamp)
    const beginBalance = asBig(data.begin_balance)
    if (!Number.isFinite(begin)) return null
    const elapsed = Math.max(0, Math.floor((now - begin) / 1000))
    const cliff = data.vesting_cliff_seconds ?? 0
    const duration = data.vesting_duration_seconds ?? 0
    let vested: bigint
    if (elapsed < cliff) vested = 0n
    else if (duration <= 0 || elapsed >= duration) vested = beginBalance
    else vested = (beginBalance * BigInt(elapsed)) / BigInt(duration)
    const withdrawn = beginBalance - balance
    let allowed = vested - withdrawn
    if (allowed < 0n) allowed = 0n
    return allowed > balance ? balance : allowed
  }
  return null
}

export function VestingDetailRows({ row, withOwner = false }: { row: VestingObject; withOwner?: boolean }): Array<{ label: string; value: ReactNode; hint?: string }> {
  const [which, data] = row.policy ?? [-1, {} as VestingPolicyData]
  const claim = vestingClaimable(row)
  const assetId = row.balance?.asset_id ?? "1.3.0"
  const rows: Array<{ label: string; value: ReactNode; hint?: string }> = []
  if (withOwner) rows.push({ label: "Owner", value: <AccountLink id={row.owner} /> })
  rows.push(
    { label: "Vesting type", value: vestingTypeLabel(row.balance_type) },
    { label: "Balance", value: <AmountView value={row.balance} /> },
    { label: "Policy", value: vestingPolicyLabel(row.policy) },
    {
      label: "Claimable now",
      hint: "Estimated from the vesting policy and the browser clock; the chain updates coin-seconds only when the balance changes.",
      value: claim == null ? "—" : <AmountView value={{ amount: claim, asset_id: assetId }} />,
    },
  )
  if (which === 1) {
    rows.push(
      { label: "Start claim", value: data.start_claim && !isNeverTime(data.start_claim) && parseChainTime(data.start_claim) > 0 ? <FormatTime time={data.start_claim} /> : translate("Any time") },
      { label: "Coin-seconds earned", hint: "Coin-days destroyed policy: balance × seconds held, capped at balance × vesting period.", value: <span className="font-mono text-xs" dir="ltr">{formatInt(data.coin_seconds_earned ?? 0)}</span> },
      { label: "Coin-seconds updated", value: data.coin_seconds_earned_last_update ? <FormatTime time={data.coin_seconds_earned_last_update} /> : "—" },
    )
  } else if (which === 0) {
    rows.push(
      { label: "Begins", value: data.begin_timestamp ? <FormatTime time={data.begin_timestamp} /> : "—" },
      { label: "Cliff", value: data.vesting_cliff_seconds ? formatDuration(data.vesting_cliff_seconds) : "—" },
      { label: "Begin balance", value: <AmountView value={{ amount: data.begin_balance ?? 0, asset_id: assetId }} /> },
    )
  }
  return rows
}
