import { accountLabel, assetSymbol, peekAsset, resolveAccounts, resolveAssets } from "./directory.ts"
import type { Amount } from "./directory.ts"
import { fetchFullAccount } from "./chain.ts"
import { asBig, formatRaw } from "./format.ts"
import { parseChainJson } from "./json.ts"
import { db } from "./node.ts"
import { OPERATIONS } from "./ops.ts"
import { coreSymbol } from "./network.ts"

export type SignedOpTuple = [number, Record<string, unknown>]

export type TxLike = {
  ref_block_num?: number
  ref_block_prefix?: number
  expiration?: string
  operations: SignedOpTuple[]
  extensions?: unknown[]
  signatures?: string[]
}

export type FeeLine = {
  index: number
  type: number
  label: string
  fee: Amount
  text: string
}

export type TxToolResult = {
  fees: FeeLine[]
  feeTotalText: string
  potential: string[]
  required: string[]
  potentialAccounts: Array<{ key: string; accounts: string[] }>
  verifyAuthority: { ok: boolean; detail: string }
  validateTransaction: { ok: boolean; detail: string }
}

const CORE_ID = "1.3.0"

function isOpTuple(value: unknown): value is SignedOpTuple {
  return Array.isArray(value) && value.length >= 2 && typeof value[0] === "number" && value[1] != null && typeof value[1] === "object"
}

/** Parse pasted JSON into a transaction-like object. Accepts a full tx or a bare operations array. */
export function parseTxJson(raw: string): TxLike {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("Paste a transaction JSON object, or an operations array.")
  let parsed: unknown
  try {
    parsed = parseChainJson(trimmed)
  } catch {
    throw new Error("Invalid JSON. Check for trailing commas or missing quotes.")
  }
  if (Array.isArray(parsed)) {
    if (!parsed.every(isOpTuple)) throw new Error("Operations array entries must look like [type, { … }].")
    return { operations: parsed, extensions: [], signatures: [] }
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Expected a transaction object or an operations array.")
  const tx = parsed as Record<string, unknown>
  const ops = tx.operations
  if (!Array.isArray(ops) || !ops.every(isOpTuple)) {
    throw new Error("Transaction JSON needs an \"operations\" array of [type, { … }] pairs.")
  }
  return {
    ref_block_num: typeof tx.ref_block_num === "number" ? tx.ref_block_num : 0,
    ref_block_prefix: typeof tx.ref_block_prefix === "number" ? tx.ref_block_prefix : 0,
    expiration: typeof tx.expiration === "string" ? tx.expiration : "2100-01-01T00:00:00",
    operations: ops,
    extensions: Array.isArray(tx.extensions) ? tx.extensions : [],
    signatures: Array.isArray(tx.signatures) ? tx.signatures.map(String) : [],
  }
}

function feeText(fee: Amount): string {
  const precision = peekAsset(fee.asset_id)?.precision ?? (fee.asset_id === CORE_ID ? 5 : 0)
  return `${formatRaw(fee.amount, precision)} ${assetSymbol(fee.asset_id) || fee.asset_id}`
}

async function formatFees(ops: SignedOpTuple[], fees: Amount[]): Promise<{ lines: FeeLine[]; totalText: string }> {
  await resolveAssets(fees.map((fee) => fee.asset_id))
  const lines = ops.map((op, index) => {
    const fee = fees[index] ?? { amount: "0", asset_id: CORE_ID }
    const type = Number(op[0])
    return {
      index,
      type,
      label: OPERATIONS[type]?.label ?? `op ${type}`,
      fee,
      text: feeText(fee),
    }
  })
  const byAsset = new Map<string, bigint>()
  for (const fee of fees) {
    if (!fee?.asset_id) continue
    byAsset.set(fee.asset_id, (byAsset.get(fee.asset_id) ?? 0n) + asBig(fee.amount))
  }
  const parts = [...byAsset.entries()].map(([id, amount]) => {
    const precision = peekAsset(id)?.precision ?? (id === CORE_ID ? 5 : 0)
    return `${formatRaw(amount, precision)} ${assetSymbol(id) || id}`
  })
  return { lines, totalText: parts.join(" + ") || `0 ${coreSymbol()}` }
}

async function mapKeysToAccounts(keys: string[]): Promise<Array<{ key: string; accounts: string[] }>> {
  if (!keys.length) return []
  const refs = (await db<string[][]>("get_key_references", [keys])) ?? []
  const rows: Array<{ key: string; accounts: string[] }> = []
  const allAccounts: string[] = []
  keys.forEach((key, index) => {
    const accounts = [...new Set(refs[index] ?? [])]
    allAccounts.push(...accounts)
    rows.push({ key, accounts })
  })
  await resolveAccounts(allAccounts)
  return rows.map((row) => ({
    key: row.key,
    accounts: row.accounts.map((id) => accountLabel(id) || id),
  }))
}

function errorDetail(error: unknown): string {
  if (error && typeof error === "object" && "message" in error && typeof (error as { message: unknown }).message === "string") {
    return (error as { message: string }).message
  }
  return error instanceof Error ? error.message : String(error)
}

/** Required fees, potential/required signers, and authority/validation checks. Never asks for private keys. */
export async function analyzeTransaction(tx: TxLike, feeAssetId = CORE_ID): Promise<TxToolResult> {
  const ops = tx.operations
  const feesRaw = await db<Amount[]>("get_required_fees", [ops, feeAssetId])
  const fees = Array.isArray(feesRaw) ? feesRaw : []
  const { lines, totalText } = await formatFees(ops, fees)

  const payload: TxLike = {
    ref_block_num: tx.ref_block_num ?? 0,
    ref_block_prefix: tx.ref_block_prefix ?? 0,
    expiration: tx.expiration ?? "2100-01-01T00:00:00",
    operations: ops,
    extensions: tx.extensions ?? [],
    signatures: tx.signatures ?? [],
  }

  let potential: string[] = []
  try {
    potential = (await db<string[]>("get_potential_signatures", [payload])) ?? []
  } catch (error) {
    potential = []
    void error
  }

  let required: string[] = []
  try {
    required = (await db<string[]>("get_required_signatures", [payload, potential])) ?? []
  } catch {
    try {
      required = (await db<string[]>("get_required_signatures", [payload, []])) ?? []
    } catch {
      required = []
    }
  }

  const potentialAccounts = await mapKeysToAccounts(potential).catch(() => potential.map((key) => ({ key, accounts: [] as string[] })))

  let verifyAuthority: { ok: boolean; detail: string }
  try {
    const ok = await db<boolean>("verify_authority", [payload])
    verifyAuthority = { ok: !!ok, detail: ok ? "Authority satisfied for the attached signatures." : "Authority not satisfied." }
  } catch (error) {
    verifyAuthority = { ok: false, detail: errorDetail(error) }
  }

  let validateTransaction: { ok: boolean; detail: string }
  try {
    const result = await db<unknown>("validate_transaction", [payload])
    validateTransaction = { ok: true, detail: typeof result === "string" ? result : "Transaction validates." }
  } catch (error) {
    validateTransaction = { ok: false, detail: errorDetail(error) }
  }

  return {
    fees: lines,
    feeTotalText: totalText,
    potential,
    required,
    potentialAccounts,
    verifyAuthority,
    validateTransaction,
  }
}

/** Build a simple transfer op and run get_required_fees (fee asset defaults to BTS). */
export async function estimateTransferFee(input: {
  from: string
  to: string
  amount: string
  asset: string
  feeAsset?: string
}): Promise<{ ops: SignedOpTuple[]; result: TxToolResult }> {
  const [fromAcc, toAcc] = await Promise.all([fetchFullAccount(input.from.trim()), fetchFullAccount(input.to.trim())])
  if (!fromAcc?.account?.id) throw new Error(`Sender not found: ${input.from}`)
  if (!toAcc?.account?.id) throw new Error(`Recipient not found: ${input.to}`)
  const assetKey = input.asset.trim()
  const feeKey = input.feeAsset?.trim() || CORE_ID
  await resolveAssets([assetKey, feeKey])
  const asset = peekAsset(assetKey)
  if (!asset?.id) throw new Error(`Asset not found: ${input.asset}`)
  const feeAssetId = peekAsset(feeKey)?.id || CORE_ID
  const precision = asset.precision ?? 0
  const rawAmount = parseAmountToRaw(input.amount, precision)
  const op: SignedOpTuple = [0, {
    fee: { amount: 0, asset_id: feeAssetId },
    from: fromAcc.account.id,
    to: toAcc.account.id,
    amount: { amount: rawAmount, asset_id: asset.id },
    extensions: [],
  }]
  const tx: TxLike = {
    ref_block_num: 0,
    ref_block_prefix: 0,
    expiration: "2100-01-01T00:00:00",
    operations: [op],
    extensions: [],
    signatures: [],
  }
  return { ops: [op], result: await analyzeTransaction(tx, feeAssetId) }
}

function parseAmountToRaw(text: string, precision: number): string {
  const trimmed = text.trim().replace(/,/g, "")
  if (!trimmed) throw new Error("Enter an amount.")
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error("Amount must be a non-negative number.")
  const [whole, frac = ""] = trimmed.split(".")
  if (frac.length > precision) throw new Error(`Amount has more than ${precision} decimal places.`)
  const padded = frac.padEnd(precision, "0")
  const raw = `${whole}${padded}`.replace(/^0+(?=\d)/, "")
  return raw || "0"
}
