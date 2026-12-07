#!/usr/bin/env node
/**
 * Precompute monthly BTS fees by operation type (mainnet, 2015-10 through the last full month)
 * into public/data/fee-history/fees-monthly.json. The All range of the daily-fees,
 * fees-by-type and fees-by-type-series charts reads this file and only queries the live
 * index for the months after its cutoff, because the public ES gateway times out on
 * full-history aggregations (payer script over hundreds of millions of documents).
 *
 *   node scripts/build-fee-history.mjs                 # resumes from tmp/fee-history/work.json
 *   node scripts/build-fee-history.mjs --fresh         # ignore the work file
 *   node scripts/build-fee-history.mjs --concurrency 2 --es https://es.bitshares.dev
 *
 * One query per month: terms on operation_type with a sum of the core-asset fee, restricted to
 * fee payer == indexed account (each operation is indexed once per touched account) and to
 * non-virtual operations. Older indexes have no is_virtual field (it appears in 2023-09), so
 * virtual operations are excluded by operation type as well. A month that times out is split
 * into halves (down to one day) and merged. Finished months are saved after each query, so the
 * run can be stopped and resumed. Fees are written in BTS with 2 decimals.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : fallback
}
const ES = (flag("es", "https://es.bitshares.dev") ?? "").replace(/\/$/, "")
const concurrency = Number(flag("concurrency", "2"))
const requestTimeoutMs = Number(flag("timeout", "150")) * 1000
const fresh = args.includes("--fresh")
const workFile = path.join(root, "tmp", "fee-history", "work.json")
const outFile = path.join(root, "public", "data", "fee-history", "fees-monthly.json")

// Operation types that are always virtual, read from the app's own table so they stay in sync.
const opsSource = readFileSync(path.join(root, "src/lib/ops.ts"), "utf8")
const table = opsSource.slice(opsSource.indexOf("export const OPERATIONS"), opsSource.indexOf("/** Call orders"))
const VIRTUAL = [...table.matchAll(/\{ slug: "[^"]+"[^}]*\}/g)].flatMap((m, type) => (m[0].includes("virtual: true") ? [type] : []))

const PAYER = {
  script: {
    script: {
      source:
        "doc['operation_history.fee_payer.keyword'].size()!=0 && doc['account_history.account.keyword'].size()!=0 && doc['operation_history.fee_payer.keyword'].value==doc['account_history.account.keyword'].value",
    },
  },
}
const FILTERS = [
  PAYER,
  { term: { "operation_history.op_object.fee.asset_id": "1.3.0" } },
  { bool: { must_not: [{ term: { "operation_history.is_virtual": true } }, { terms: { operation_type: VIRTUAL } }] } },
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z")

async function queryRange(index, start, end) {
  const body = {
    size: 0,
    track_total_hits: false,
    query: { bool: { filter: [{ range: { "block_data.block_time": { gte: iso(start), lte: iso(end) } } }, ...FILTERS] } },
    aggs: { rows: { terms: { field: "operation_type", size: 100 }, aggs: { fee: { sum: { field: "operation_history.op_object.fee.amount" } } } } },
  }
  const response = await fetch(`${ES}/${index}/_search?ignore_unavailable=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(requestTimeoutMs),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = JSON.parse(text)
  if (data.error) throw new Error(data.error.reason || "ES error")
  const out = {}
  for (const bucket of data.aggregations?.rows?.buckets ?? []) out[String(bucket.key)] = bucket.fee?.value ?? 0
  return out
}

function add(into, part) {
  for (const [key, value] of Object.entries(part)) into[key] = (into[key] ?? 0) + value
  return into
}

/** One attempt per range with two retries; on failure split the range in half. */
async function adaptive(index, start, end, label, depth = 0) {
  let lastError
  for (let attempt = 0; attempt < (depth === 0 ? 2 : 3); attempt += 1) {
    try {
      return await queryRange(index, start, end)
    } catch (error) {
      lastError = error
      await sleep(1500 * (attempt + 1))
    }
  }
  const span = end.getTime() - start.getTime()
  if (span < 86400000 * 1.5) throw new Error(`${label}: ${lastError?.message ?? lastError}`)
  const mid = new Date(start.getTime() + Math.floor(span / 2 / 1000) * 1000)
  console.log(`  split ${label} ${iso(start).slice(0, 10)}..${iso(end).slice(0, 10)} after ${lastError?.message}`)
  const left = await adaptive(index, start, mid, label, depth + 1)
  const right = await adaptive(index, new Date(mid.getTime() + 1000), end, label, depth + 1)
  return add(left, right)
}

function monthList() {
  const now = new Date()
  const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  const months = []
  for (let cursor = new Date(Date.UTC(2015, 9, 1)); cursor <= lastMonthStart; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    months.push(cursor.toISOString().slice(0, 7))
  }
  return months
}

const months = monthList()
mkdirSync(path.dirname(workFile), { recursive: true })
mkdirSync(path.dirname(outFile), { recursive: true })
const done = !fresh && existsSync(workFile) ? JSON.parse(readFileSync(workFile, "utf8")) : {}
const pending = months.filter((month) => !done[month])
console.log(`virtual types: ${VIRTUAL.join(",")}; months ${months[0]}..${months.at(-1)} (${months.length}), pending ${pending.length}, concurrency ${concurrency}`)

let next = 0
const started = Date.now()
async function worker() {
  while (next < pending.length) {
    const month = pending[next]
    next += 1
    const [year, mm] = month.split("-").map(Number)
    const start = new Date(Date.UTC(year, mm - 1, month === "2015-10" ? 13 : 1))
    const end = new Date(Date.UTC(year, mm, 1) - 1000)
    const t0 = Date.now()
    done[month] = await adaptive(`bitshares-${month}`, start, end, month)
    writeFileSync(workFile, JSON.stringify(done))
    const total = Object.values(done[month]).reduce((sum, value) => sum + value, 0) / 1e5
    console.log(`${month} ${((Date.now() - t0) / 1000).toFixed(1)}s  ${total.toFixed(2)} BTS  (${Object.keys(done).length}/${months.length}, ${((Date.now() - started) / 60000).toFixed(1)} min)`)
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()))

const types = [...new Set(months.flatMap((month) => Object.keys(done[month] ?? {})))].map(Number).sort((a, b) => a - b)
const fees = {}
for (const type of types) fees[type] = months.map((month) => Math.round(((done[month]?.[type] ?? 0) / 1e5) * 100) / 100)
const output = {
  generated_at: new Date().toISOString(),
  cutoff: months.at(-1),
  first_month: months[0],
  unit: "BTS",
  note: "Monthly core-asset fees by operation type, fee payer only, virtual operations excluded. Built by scripts/build-fee-history.mjs.",
  months,
  fees,
}
writeFileSync(outFile, JSON.stringify(output))
const grand = Object.values(fees).flat().reduce((sum, value) => sum + value, 0)
console.log(`wrote ${outFile} types=${types.length} total=${grand.toFixed(2)} BTS in ${((Date.now() - started) / 60000).toFixed(1)} min`)
