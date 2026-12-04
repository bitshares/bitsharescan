#!/usr/bin/env python3
"""Daily snapshot of every witness's total_missed counter, for the missed-blocks trend on the witnesses page.

The chain only keeps the running total (witness_object.total_missed), so the trend is built from one
snapshot per UTC day. Running it again on the same day replaces that day's entry. Keeps the last 730 days.
Writes public/data/witness-missed.json:
  {"version": 1, "updatedAt": ISO, "snapshots": [{"date": "YYYY-MM-DD", "time": ISO, "headBlock": n,
    "active": [witness numbers], "missed": {"<witness number>": total_missed}}]}
Witness numbers are the last part of the 1.6.x id.

Usage: python3 scripts/witness-missed.py [node_url]
"""
import datetime, json, os, sys, time, urllib.request

NODE = sys.argv[1] if len(sys.argv) > 1 else "https://api.bitshares.dev"
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "data", "witness-missed.json")
KEEP_DAYS = 730


def call(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "call", "params": [0, method, params]}).encode()
    req = urllib.request.Request(NODE, data=body, headers={"content-type": "application/json", "User-Agent": "BitSharesScan snapshot"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.load(r)
            if "error" in data:
                raise RuntimeError(data["error"])
            return data["result"]
        except Exception as e:  # noqa: BLE001
            if attempt == 4:
                raise
            sys.stderr.write(f"{method} retry {attempt + 1}: {e}\n")
            time.sleep(2 + attempt * 3)


def main():
    now = datetime.datetime.now(datetime.timezone.utc)
    dyn = call("get_dynamic_global_properties", [])
    gp = call("get_global_properties", [])
    count = call("get_witness_count", [])
    missed = {}
    ids = [f"1.6.{i}" for i in range(1, count + 1)]
    for i in range(0, len(ids), 100):
        for w in call("get_objects", [ids[i:i + 100]]):
            if w:
                missed[w["id"].split(".")[2]] = int(w.get("total_missed", 0))
    snap = {
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "headBlock": dyn["head_block_number"],
        "active": sorted(int(x.split(".")[2]) for x in gp["active_witnesses"]),
        "missed": missed,
    }
    data = {"version": 1, "snapshots": []}
    if os.path.exists(OUT):
        with open(OUT) as f:
            data = json.load(f)
    snaps = [s for s in data.get("snapshots", []) if s.get("date") != snap["date"]]
    snaps.append(snap)
    snaps.sort(key=lambda s: s["date"])
    data = {"version": 1, "updatedAt": snap["time"], "snapshots": snaps[-KEEP_DAYS:]}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    os.replace(tmp, OUT)
    print(f"wrote {OUT}: {len(data['snapshots'])} snapshots, {len(missed)} witnesses, block {snap['headBlock']}")


if __name__ == "__main__":
    main()
