#!/usr/bin/env python3
"""Snapshot of unclaimed balance objects (1.15.x), mostly genesis allocations never claimed.

The node has no "list all balance objects" call, so this reads 1.15.0 upward in batches of
1,000 with get_objects until a long run of empty batches past the highest id seen.
Too heavy for the browser (about 110k objects), so the site loads this static file.
Writes public/data/unclaimed-balances.json (summary and top 100) and, from the same scan,
public/data/unclaimed-bts-ranking.json (every BTS balance object, for the "view all" page).

Usage: python3 scripts/unclaimed-balances.py [node_url]
"""
import datetime, json, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

NODE = sys.argv[1] if len(sys.argv) > 1 else "https://api.bts.mobi/ws"
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "data", "unclaimed-balances.json")
BATCH = 1000
EMPTY_BATCHES_TO_STOP = 20   # 20,000 ids past the last hit with nothing found
OUT_RANKING = os.path.join(os.path.dirname(__file__), "..", "public", "data", "unclaimed-bts-ranking.json")
TOP = 100
EPOCH = "1970-01-01T00:00:00"


def call(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "call", "params": [0, method, params]}).encode()
    req = urllib.request.Request(NODE, data=body, headers={"content-type": "application/json", "User-Agent": "BitSharesScan snapshot"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            if "error" in data:
                raise RuntimeError(data["error"])
            return data["result"]
        except Exception as e:  # noqa: BLE001
            if attempt == 4:
                raise
            sys.stderr.write(f"{method} retry {attempt + 1}: {e}\n")
            time.sleep(2 + attempt * 3)


def batch(start):
    return call("get_objects", [[f"1.15.{i}" for i in range(start, start + BATCH)]])


def main():
    started = datetime.datetime.now(datetime.timezone.utc)
    dyn = call("get_dynamic_global_properties", [])
    core = call("get_objects", [["2.3.0"]])[0]
    rows, start, max_id, empty_run = [], 0, -1, 0
    with ThreadPoolExecutor(8) as pool:
        while empty_run < EMPTY_BATCHES_TO_STOP:
            starts = [start + i * BATCH for i in range(8)]
            for s, result in zip(starts, pool.map(batch, starts)):
                hits = [x for x in result if x]
                if hits:
                    rows.extend(hits)
                    max_id = max(max_id, max(int(x["id"].split(".")[2]) for x in hits))
                    empty_run = 0
                elif s > max_id:
                    empty_run += 1
            start += 8 * BATCH
    scanned_to = start - 1
    by_asset = {}
    for x in rows:
        a = x["balance"]["asset_id"]
        slot = by_asset.setdefault(a, {"asset_id": a, "count": 0, "amount": 0})
        slot["count"] += 1
        slot["amount"] += int(x["balance"]["amount"])
    core_rows = [x for x in rows if x["balance"]["asset_id"] == "1.3.0"]
    core_rows.sort(key=lambda x: (-int(x["balance"]["amount"]), int(x["id"].split(".")[2])))
    buckets = [(0, 1), (1, 100), (100, 1_000), (1_000, 10_000), (10_000, 100_000), (100_000, 1_000_000), (1_000_000, None)]
    dist = []
    for lo, hi in buckets:
        sel = [int(x["balance"]["amount"]) for x in core_rows if int(x["balance"]["amount"]) >= lo * 100000 and (hi is None or int(x["balance"]["amount"]) < hi * 100000)]
        dist.append({"min": lo, "max": hi, "count": len(sel), "amount": str(sum(sel))})
    out = {
        "generatedAt": started.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "finishedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "node": NODE,
        "headBlock": dyn.get("head_block_number"),
        "headTime": dyn.get("time"),
        "scannedFrom": "1.15.0",
        "scannedTo": f"1.15.{scanned_to}",
        "maxId": f"1.15.{max_id}",
        "objects": len(rows),
        "core": {
            "count": len(core_rows),
            "amount": str(sum(int(x["balance"]["amount"]) for x in core_rows)),
            "currentSupply": str(core.get("current_supply")),
            "vesting": sum(1 for x in core_rows if x.get("vesting_policy")),
            "partlyClaimed": sum(1 for x in core_rows if x.get("last_claim_date", EPOCH) != EPOCH),
        },
        "vesting": sum(1 for x in rows if x.get("vesting_policy")),
        "partlyClaimed": sum(1 for x in rows if x.get("last_claim_date", EPOCH) != EPOCH),
        "distribution": dist,
        "assets": sorted(({**v, "amount": str(v["amount"])} for v in by_asset.values()), key=lambda v: -v["count"]),
        "top": [
            {
                "id": x["id"],
                "owner": x["owner"],
                "amount": str(x["balance"]["amount"]),
                "vesting": bool(x.get("vesting_policy")),
                "lastClaim": None if x.get("last_claim_date", EPOCH) == EPOCH else x["last_claim_date"],
            }
            for x in core_rows[:TOP]
        ],
    }
    # Compact full ranking: rows are [id without "1.15.", owner address, raw amount (BTS, precision 5),
    # flags (1 = has vesting policy, 2 = partly claimed), last claim time (only when flag 2)].
    ranking_rows = []
    for x in core_rows:
        claimed = x.get("last_claim_date", EPOCH) != EPOCH
        flags = (1 if x.get("vesting_policy") else 0) | (2 if claimed else 0)
        row = [int(x["id"].split(".")[2]), x["owner"], int(x["balance"]["amount"]), flags]
        if claimed:
            row.append(x["last_claim_date"])
        ranking_rows.append(row)
    ranking = {
        "generatedAt": out["generatedAt"],
        "headBlock": out["headBlock"],
        "asset": "1.3.0",
        "precision": 5,
        "count": len(ranking_rows),
        "rows": ranking_rows,
    }
    with open(OUT_RANKING, "w") as f:
        json.dump(ranking, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")
    print(json.dumps({k: out[k] for k in ("generatedAt", "finishedAt", "headBlock", "scannedTo", "maxId", "objects", "core", "vesting", "partlyClaimed")}, indent=1))
    print("top:", out["top"][0])
    print("ranking rows:", len(ranking_rows), "first:", ranking_rows[0])


if __name__ == "__main__":
    main()
