import { db } from "./node.ts"

export type ChainProperties = {
  chainId: string
  minWitnessCount: number | null
  minCommitteeCount: number | null
  specialAccounts: number | null
  specialAssets: number | null
}

/** Chain property object 2.11.0: the chain id and the parameters fixed at genesis. */
export async function fetchChainProperties(): Promise<ChainProperties> {
  const rows = await db<Array<{ chain_id?: string; immutable_parameters?: Record<string, number> } | null>>("get_objects", [["2.11.0"]])
  const row = rows?.[0]
  const imm = row?.immutable_parameters ?? {}
  const num = (value: unknown) => (typeof value === "number" ? value : null)
  return {
    chainId: row?.chain_id ?? "",
    minWitnessCount: num(imm.min_witness_count),
    minCommitteeCount: num(imm.min_committee_member_count),
    specialAccounts: num(imm.num_special_accounts),
    specialAssets: num(imm.num_special_assets),
  }
}
