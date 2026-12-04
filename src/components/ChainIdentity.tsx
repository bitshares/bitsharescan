import { CopyButton } from "./widgets.tsx"
import { fetchChainProperties, type ChainProperties } from "../lib/chainProps.ts"
import { formatInt } from "../lib/format.ts"
import { useQuery } from "../hooks/useQuery.ts"
import { useI18n } from "../lib/i18n.tsx"

export function useChainProperties() {
  return useQuery(() => fetchChainProperties(), [])
}

/** KeyValue rows for the chain id and the genesis-fixed parameters (object 2.11.0). */
export function chainPropertyRows(props: ChainProperties | null | undefined) {
  const num = (value: number | null | undefined) => (value == null ? "—" : formatInt(value))
  return [
    {
      label: "Chain ID",
      hint: "Hash of the genesis state. Every transaction signs over it, so a signature is valid on this chain only.",
      value: props?.chainId ? <span className="inline-flex min-w-0 items-start gap-1"><span className="min-w-0 break-all font-mono text-xs leading-5" dir="ltr">{props.chainId}</span><CopyButton value={props.chainId} /></span> : "—",
    },
    { label: "Minimum witnesses", hint: "Fixed at genesis (immutable_parameters.min_witness_count).", value: num(props?.minWitnessCount) },
    { label: "Minimum committee members", hint: "Fixed at genesis (immutable_parameters.min_committee_member_count).", value: num(props?.minCommitteeCount) },
    { label: "Special accounts", hint: "Reserved account ids 1.2.0 upward, such as committee-account and null-account (immutable_parameters.num_special_accounts).", value: num(props?.specialAccounts) },
    { label: "Special assets", hint: "Reserved asset ids 1.3.0 upward (immutable_parameters.num_special_assets).", value: num(props?.specialAssets) },
  ]
}

/** Compact strip for the home page. */
export function ChainIdentityStrip() {
  const { t } = useI18n()
  const query = useChainProperties()
  const props = query.data
  const items: Array<[string, number | null | undefined]> = [
    ["Minimum witnesses", props?.minWitnessCount],
    ["Minimum committee members", props?.minCommitteeCount],
    ["Special accounts", props?.specialAccounts],
    ["Special assets", props?.specialAssets],
  ]
  return (
    <section className="mt-3 rounded-xl border border-line bg-card px-4 py-3" data-chain-identity="">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
        <div className="min-w-0">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">{t("Chain ID")}</div>
          <div className="mt-0.5 flex min-w-0 items-start gap-1">
            <span className="min-w-0 break-all font-mono text-xs leading-5 text-ink" dir="ltr">{props?.chainId || "—"}</span>
            {props?.chainId ? <CopyButton value={props.chainId} /> : null}
          </div>
        </div>
        <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4" title={t("Fixed at genesis (object 2.11.0)")}>
          {items.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{t(label)}</dt>
              <dd className="text-sm font-semibold text-ink">{value == null ? "—" : formatInt(value)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}
