#!/usr/bin/env python3
"""Daily BitShares mainnet chain activity (operations, transactions, active
accounts, new accounts) from the public Elasticsearch operation index
(es.bitshares.dev). Stdlib only.

  python3 scripts/chain-activity.py            # incremental: recompute the last 2 days, append newer complete days
  python3 scripts/chain-activity.py --full     # full backfill since mainnet genesis (2015-10-13)

Counting (UTC days, complete days only):
  ops         exact: operation-history ids (1.11.x) are sequential over every
              operation incl. virtual ones, so ops(day) = max id(day) - max id(previous day).
  txs         distinct non-empty block_data.trx_id (ES cardinality / HyperLogLog).
  active      distinct fee payers of non-virtual operations (cardinality).
  newAccounts distinct account_create operations (cardinality).
Cardinality aggregations use precision_threshold=40000: near exact below that,
typically within ~1% above it.
Writes public/data/chain-activity.json."""
import datetime, json, os, sys, time, urllib.request, urllib.error

ES = "https://es.bitshares.dev"
UA = "Mozilla/5.0 (BitSharesScan chain activity snapshot)"
GENESIS = datetime.date(2015, 10, 13)
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "data", "chain-activity.json")
VIRTUAL_TYPES = [4, 42, 44, 46, 51, 53, 74]  # fill_order, asset_settle_cancel, fba_distribute, execute_bid, htlc_redeemed, htlc_refund, credit_deal_expired
PT = 40000
MAX_OP_TYPE = 100  # BitShares operation types are well below this
FIELDS = ["date", "ops", "txs", "active", "newAccounts"]

def card(field, flt=None):
    agg = {"cardinality": {"field": field, "precision_threshold": PT}}
    return {"filter": flt, "aggs": {"n": agg}} if flt else agg

def month_start(d):
    return d.replace(day=1)

def add_month(d, n=1):
    m = d.month - 1 + n
    return datetime.date(d.year + m // 12, m % 12 + 1, 1)

def search(indices, body, tries=5):
    url = f"{ES}/{indices}/_search?ignore_unavailable=true&request_cache=true"
    data = json.dumps(body).encode()
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", "User-Agent": UA})
            with urllib.request.urlopen(req, timeout=300) as r:
                res = json.load(r)
            if res.get("timed_out") or (res.get("_shards") or {}).get("failed"):
                raise RuntimeError(f"partial result: {res.get('_shards')}")
            return res
        except (urllib.error.URLError, RuntimeError, TimeoutError, ConnectionError) as e:
            sys.stderr.write(f"  retry {i+1}/{tries}: {e}\n")
            time.sleep(5 * (i + 1))
    raise SystemExit("Elasticsearch request failed repeatedly")

def fetch_range(start, end):
    """Per-day buckets for [start, end) (dates). Returns {date: bucket}."""
    m0, m1 = add_month(month_start(start), -1), add_month(month_start(end - datetime.timedelta(days=1)), 1)
    idx, m = [], m0
    while m <= m1:
        idx.append(f"bitshares-{m.year}-{m.month:02d}")
        m = add_month(m)
    body = {
        "size": 0,
        # The public index has a few non-chain test documents (unknown operation types, "probe" markers); skip them.
        "query": {"bool": {
            "filter": [{"range": {"block_data.block_time": {"gte": f"{start}T00:00:00", "lt": f"{end}T00:00:00"}}}],
            "must_not": [{"exists": {"field": "probe_note"}}, {"range": {"operation_type": {"gte": MAX_OP_TYPE}}}],
        }},
        "aggs": {"d": {
            "date_histogram": {"field": "block_data.block_time", "calendar_interval": "day", "min_doc_count": 0, "format": "yyyy-MM-dd",
                               "extended_bounds": {"min": str(start), "max": str(end - datetime.timedelta(days=1))}},
            "aggs": {
                "maxid": {"max": {"field": "operation_id_num"}},
                "minid": {"min": {"field": "operation_id_num"}},
                "txs": card("block_data.trx_id.keyword", {"bool": {"must_not": [{"term": {"block_data.trx_id.keyword": ""}}]}}),
                "act": card("operation_history.fee_payer.keyword", {"bool": {"must_not": [
                    {"term": {"operation_history.is_virtual": True}}, {"terms": {"operation_type": VIRTUAL_TYPES}}]}}),
                "na": card("operation_id_num", {"term": {"operation_type": 5}}),
            }}},
    }
    res = search(",".join(idx), body)
    out = {}
    for b in res["aggregations"]["d"]["buckets"]:
        out[b["key_as_string"]] = {
            "docs": b["doc_count"],
            "max": b["maxid"]["value"], "min": b["minid"]["value"],
            "txs": int(b["txs"]["n"]["value"]), "active": int(b["act"]["n"]["value"]), "na": int(b["na"]["n"]["value"]),
        }
    return out

def build_points(buckets, prev_max):
    """Turn raw buckets (sorted by date) into point rows. prev_max = max op id of the day before the first bucket (or None)."""
    pts, gaps = [], []
    for day in sorted(buckets):
        b = buckets[day]
        if not b["docs"] or b["max"] is None:
            gaps.append(day)
            pts.append([day, 0, 0, 0, 0])
            continue
        mx, mn = int(b["max"]), int(b["min"])
        ops = mx - prev_max if prev_max is not None else mx - mn + 1
        if prev_max is not None and mn != prev_max + 1:
            sys.stderr.write(f"  WARNING {day}: first op id {mn} != previous max+1 ({prev_max + 1}); check the index for stray documents\n")
        if ops < 0 or ops > 20_000_000:
            sys.stderr.write(f"  WARNING {day}: implausible operation count {ops}\n")
        pts.append([day, ops, b["txs"], b["active"], b["na"]])
        prev_max = mx
    return pts, gaps, prev_max

def today_utc():
    return datetime.datetime.now(datetime.timezone.utc).date()

def write(points, max_op_id):
    points.sort(key=lambda p: p[0])
    doc = {
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "es.bitshares.dev (BitShares mainnet operation index)",
        "notes": "UTC days. ops exact from sequential operation ids (incl. virtual ops); txs, active (distinct fee payers of non-virtual ops) and newAccounts are Elasticsearch cardinality (HyperLogLog, precision_threshold 40000) estimates.",
        "fields": FIELDS,
        "first": points[0][0] if points else None,
        "last": points[-1][0] if points else None,
        "count": len(points),
        "maxOpId": max_op_id,
        "points": points,
    }
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
        f.write("\n")
    os.replace(tmp, OUT)
    print(f"wrote {OUT}: {doc['count']} days {doc['first']}..{doc['last']}, {os.path.getsize(OUT)} bytes")

def full():
    end = today_utc()
    points, prev, gaps = [], None, []
    m = month_start(GENESIS)
    while m < end:
        s, e = max(m, GENESIS), min(add_month(m), end)
        t = time.time()
        b = fetch_range(s, e)
        pts, g, prev = build_points(b, prev)
        points += pts; gaps += g
        print(f"{s}..{e}: {len(pts)} days, ops {sum(p[1] for p in pts)}, {time.time()-t:.1f}s", flush=True)
        m = add_month(m)
        time.sleep(1)
    if gaps:
        print("days without data:", gaps)
    write(points, prev)

def incremental():
    with open(OUT) as f:
        doc = json.load(f)
    pts = doc["points"]
    end = today_utc()
    # recompute the last 2 stored days; fetch one extra day before them for the op-id baseline
    keep = pts[:-2]
    base_day = datetime.date.fromisoformat(keep[-1][0])
    start = base_day
    if start + datetime.timedelta(days=1) >= end:
        print("nothing to do"); return
    buckets = {}
    s = start
    while s < end:  # chunk by month to keep each request small
        e = min(add_month(month_start(s)), end)
        buckets.update(fetch_range(s, e)); s = e
        time.sleep(1)
    base = buckets.pop(str(base_day))
    new, gaps, mx = build_points(buckets, int(base["max"]))
    if gaps:
        print("days without data:", gaps)
    write(keep + new, mx)

if __name__ == "__main__":
    if "--full" in sys.argv or not os.path.exists(OUT):
        full()
    else:
        incremental()
