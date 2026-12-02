#!/usr/bin/env python3
"""Coverage-aware migration sampling. Reuse the unchanged 7H verifier.
Select from native lifecycle evidence and timestamp availability, not parity
outcomes or reserve residuals; original 5-second tolerance stays unchanged.
"""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
audit=load("migration","rust7h-audit.py")
def select(db,at,n):
    rows=db.execute("""SELECT e.chain_at,e.slot,e.receipt_id,e.received,e.body
       FROM event e WHERE e.program='pumpfun' AND e.name='CompletePumpAmmMigrationEvent'
       AND e.state='LIFECYCLE' AND e.chain_at BETWEEN ? AND ? AND e.received<=?
       ORDER BY e.chain_at DESC,e.receipt_id,e.key LIMIT 2049""",(at-3600000,at,at)).fetchall()
    if len(rows)>2048:raise ValueError("migration selection population bound")
    ranked=[];seen=set()
    for start,slot,receipt,received,body in rows:
        f=json.loads(body)["fields"];mint=f.get("mint");pair=f.get("pool");quote=audit.symbol(f.get("quote_mint"))
        if not mint or mint in seen or not quote or pair!=audit.pool(mint,f["quote_mint"]):continue
        seen.add(mint)
        near=0
        for horizon in (15000,60000,300000):
            end=start+horizon
            if end>at:continue
            witness=db.execute("""SELECT 1 FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind='AMM_EXECUTION_PRICE'
                   AND chain_at BETWEEN ? AND ? AND slot>? AND receipt_id>=? AND received BETWEEN ? AND ? LIMIT 1""",
                   (mint,pair,quote,end-5000,end,slot,receipt,received,at)).fetchone()
            near+=int(witness is not None)
        ranked.append((-near,-start,mint))
    keys=[m for _,_,m in sorted(ranked)[:max(1,n-2)]]
    # Preserve controls and completion-only observations; do not select by
    # any native-vs-independent output comparison.
    for mint in audit.g.select(db,at,n*2):
        if mint not in keys and len(keys)<n:keys.append(mint)
    return keys
if __name__=="__main__":
    audit.select=select
    raise SystemExit(audit.main())
