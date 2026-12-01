#!/usr/bin/env python3
"""RUST.6R.B: explain censored landmarks without labeling absence as fraud.
Observed decoded evidence only. Current event states, not historical state replay.
"""
import argparse
import collections
import contextlib
import json
from pathlib import Path
import sqlite3
import time

def classify(end,watermark,other,rejected):
    if end>watermark:return "FOLLOWUP_BEYOND_OBSERVED_MARKET_WATERMARK"
    if rejected:return "NONCANONICAL_OR_PENDING_NATIVE_EVIDENCE"
    if other:return "OTHER_CANONICAL_SERIES_OBSERVED"
    return "NO_MATCHED_FOLLOWUP_EVIDENCE"

def run(db,report):
    at=report["asOfMs"];rid=report["canonicalRowid"];cursor=report["projectionCursor"]
    high=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    if high<cursor or db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]<rid:
        raise ValueError("research snapshot not available")
    watermark=db.execute("SELECT coalesce(max(chain_at),0) FROM trade WHERE rowid<=? AND received<=? AND chain_at<=?",(rid,at,at)).fetchone()[0]
    items=[];counts=collections.Counter();states=collections.Counter();anchorless=0;sample_count=0
    # One bounded, narrow scan over decoded trade events in the study period.
    # Unknown AMM pool mappings are intentionally not guessed from wallets.
    minimum=min((ep["launch"]["chain_at"] for ep in report["episodes"]),default=at)
    rejected=collections.defaultdict(list);matched=0;unmapped=0
    for mint,pair,ts,state,key in db.execute("""SELECT CASE WHEN e.program='pumpfun' THEN json_extract(e.body,'$.fields.mint') ELSE p.mint END,
         CASE WHEN e.program='pumpfun' THEN NULL ELSE json_extract(e.body,'$.fields.pool') END,e.chain_at,e.state,e.key
         FROM event e LEFT JOIN pool p ON e.program='pumpswap' AND p.address=json_extract(e.body,'$.fields.pool')
         WHERE e.receipt_id<=? AND e.received<=? AND e.chain_at BETWEEN ? AND ?
         AND ((e.program='pumpfun' AND e.name='TradeEvent') OR (e.program='pumpswap' AND e.name IN ('BuyEvent','SellEvent')))
         AND NOT EXISTS(SELECT 1 FROM trade t WHERE t.key=e.key AND t.rowid<=?) LIMIT 1000001""",(cursor,at,minimum,at,rid)):
        matched+=1
        if matched>1000000:raise ValueError("noncanonical evidence budget exceeded")
        if mint is None:unmapped+=1;continue
        rejected[mint].append((ts,state,key,pair))
    for ep in report["episodes"]:
        mint=ep["launch"]["mint"]
        for sample in ep["landmarks"]:
            sample_count+=1
            cutoff=sample["cutoffMs"];end=cutoff+300000
            if not sample["seriesOutcomes"]:anchorless+=1
            for outcome in sample["seriesOutcomes"]:
                if outcome["outcome"]!="CENSORED":continue
                pair,quote,kind=outcome["series"]
                other=db.execute("""SELECT count(*) FROM trade WHERE mint=? AND chain_at>? AND chain_at<=?
                    AND received<=? AND rowid<=? AND NOT(pair=? AND quote_symbol=? AND price_kind=?)""",
                    (mint,cutoff,at,at,rid,pair,quote,kind)).fetchone()[0]
                non=[x for x in rejected[mint] if cutoff<x[0]<=at]
                by_state=collections.Counter(x[1] for x in non);states.update(by_state)
                reason=classify(end,watermark,other,non);counts[reason]+=1
                items.append({"mint":mint,"landmarkMs":sample["landmarkMs"],"series":outcome["series"],
                    "anchorEvent":outcome["anchorEvent"],"horizonEndMs":end,"reason":reason,
                    "otherSeriesTrades":other,"noncanonicalDecodedEvents":len(non),"eventStatesAtAudit":dict(by_state),
                    "exampleEventKeys":[x[2] for x in non[:5]]})
    expected=sum(o["outcome"]=="CENSORED" for ep in report["episodes"] for s in ep["landmarks"] for o in s["seriesOutcomes"])
    return {"phase":"RUST.6R.B","passed":len(items)==expected,"projectionCursor":cursor,"auditProjectionCursor":high,
        "asOfMs":at,"observedMarketWatermarkMs":watermark,"landmarks":sample_count,"landmarksWithoutAnchor":anchorless,
        "censoredSeries":expected,"reasonCounts":dict(counts),"noncanonicalStatesAcrossLandmarks":dict(states),
        "unmappedDecodedTradeEventsInStudy":unmapped,"items":items,"coverageComplete":False,"retirementAuthorized":False,
        "limitations":["Watermark is latest observed canonical chain time, not complete provider coverage.",
            "Current event states and pool mappings may have changed since the research snapshot; historical trade rowid limits are preserved.",
            "Overlapping landmarks count repeated evidence; no inference of death from silence.",
            "Unmapped native AMM events cannot be assigned to a launch; unknown or missing provider observations remain unknown."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args()
    path=a.directory/"meme-token-v1.sqlite"
    if not path.is_file() or path.is_symlink() or a.output.exists():p.error("unsafe input or existing output")
    t=time.monotonic()
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN")
        r=run(db,json.loads(a.research.read_text()));db.rollback()
    r["elapsedSeconds"]=time.monotonic()-t
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:json.dump(r,out,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in r.items() if k!="items"},indent=2))
    return 0 if r["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
