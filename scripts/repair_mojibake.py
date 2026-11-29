"""One-off repair for project names mangled before the decoder fix (§5.20).

Until `ingest/http.py` existed, every JSON body went through
`requests.Response.json()`, which decoded with `errors="replace"` and turned
URA's stray CP1252 bytes into U+FFFD. The damage is permanent in the archive
because `property_name` is part of `Transaction.dedup_key`: a corrected name
hashes to a *different* key, so simply re-running the ingest would insert the
repaired rows alongside the mangled ones — 11 duplicates, and 11 phantom "new
sales" in the updates feed, since `first_seen` would be today.

So the key has to be rewritten in place, with `first_seen` untouched. After
this runs, the next live pull computes the same key as the repaired row and
updates it, as idempotency intends.

No DELETE, in keeping with `ingest/store.py` — this only ever rewrites two
columns of rows that already exist. Idempotent: a second run finds nothing.
Dry run by default; pass --apply to write.

The corrected spellings are not guesses. They were read from the raw bytes of
a live pull (batch 3 offset 8,727,435 and batch 2 offset 3,223,568), where the
names are `VERD\xc9 JOO CHIAT` and `ENCHANT\xc9` in CP1252. An unrecognised
mangled name is reported, never guessed at.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

REPLACEMENT = "�"

# mangled -> true name, as served by URA.
KNOWN = {
    "VERD� JOO CHIAT": "VERDÉ JOO CHIAT",
    "ENCHANT�": "ENCHANTÉ",
}


def dedup_key(source, property_name, txn_date, price, area_sqm, storey_range) -> str:
    """Byte-identical to `Transaction.dedup_key` + the `json.dumps` in
    `Store.upsert_many`. Reproduced rather than imported because the ingest
    builds it from a parsed record and this builds it from a stored row; the
    self-check below proves the two agree."""
    return json.dumps((
        source,
        property_name,
        txn_date,
        round(float(price), 2),
        round(float(area_sqm), 2),
        storey_range,
    ))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="data/transactions.db", type=Path)
    ap.add_argument("--apply", action="store_true", help="write the repair")
    args = ap.parse_args(argv)

    con = sqlite3.connect(args.db)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT id, dedup_key, source, property_name, txn_date, price, area_sqm,"
        "       storey_range, first_seen"
        "  FROM transactions WHERE instr(property_name, ?) > 0",
        (REPLACEMENT,),
    ).fetchall()

    if not rows:
        print("nothing to repair — no property_name holds U+FFFD")
        return 0

    names = sorted({r["property_name"] for r in rows})
    unknown = [n for n in names if n not in KNOWN]
    if unknown:
        print("REFUSING: no verified spelling for:", file=sys.stderr)
        for n in unknown:
            print(f"  {n!r}", file=sys.stderr)
        print("Add it to KNOWN only from URA's raw bytes, never by guessing.",
              file=sys.stderr)
        return 2

    # Self-check: rebuilding each row's *current* key must reproduce what is
    # stored. If it doesn't, this script's idea of the key is wrong and the
    # repaired key would be wrong too — so stop rather than corrupt the index.
    for r in rows:
        rebuilt = dedup_key(r["source"], r["property_name"], r["txn_date"],
                            r["price"], r["area_sqm"], r["storey_range"])
        if rebuilt != r["dedup_key"]:
            print("REFUSING: cannot reproduce the stored dedup key for row "
                  f"{r['id']}:\n  stored:  {r['dedup_key']}\n  rebuilt: {rebuilt}",
                  file=sys.stderr)
            return 3
    print(f"self-check passed: rebuilt {len(rows)} stored keys exactly")

    plan = []
    for r in rows:
        fixed = KNOWN[r["property_name"]]
        plan.append((r["id"], fixed, dedup_key(
            r["source"], fixed, r["txn_date"], r["price"], r["area_sqm"],
            r["storey_range"])))

    # A repaired key must not collide with a row that already exists.
    for _id, fixed, key in plan:
        hit = con.execute(
            "SELECT id FROM transactions WHERE dedup_key = ? AND id != ?",
            (key, _id)).fetchone()
        if hit:
            print(f"REFUSING: repaired key for row {_id} already belongs to "
                  f"row {hit['id']}", file=sys.stderr)
            return 4

    for name in names:
        n = sum(1 for r in rows if r["property_name"] == name)
        print(f"  {name!r} -> {KNOWN[name]!r}  ({n} row{'s' if n != 1 else ''})")
    print(f"first_seen is left untouched on all {len(rows)} rows")

    if not args.apply:
        print("\ndry run — pass --apply to write")
        return 0

    with con:
        con.executemany(
            "UPDATE transactions SET property_name = ?, dedup_key = ? WHERE id = ?",
            [(fixed, key, _id) for _id, fixed, key in plan],
        )
    left = con.execute(
        "SELECT count(*) FROM transactions WHERE instr(property_name, ?) > 0",
        (REPLACEMENT,)).fetchone()[0]
    print(f"\nrepaired {len(plan)} rows; {left} mangled name(s) remain")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
