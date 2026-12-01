#!/usr/bin/env python3
"""RUST.6I: independent latest shadow snapshot verification."""
import argparse
import collections
import contextlib
import json
import math
from pathlib import Path
import sqlite3

def uri(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("unsafe or missing file "+str(path))
    return path.resolve().as_uri()+"?mode=ro"

def audit(db,sh):
    scan,encoded=sh.execute("SELECT id,report FROM scans ORDER BY id DESC LIMIT 1").fetchone()
    r=json.loads(encoded);at=r["asOfMs"];cursor=r["projectionCursor"];rowid=r["canonicalRowid"]
    errors=collections.Counter();examples=[]
    def check(ok,kind,mint=None):
        if not ok:
            errors[kind]+=1
            if len(examples)<30:
                examples.append({"kind":kind,"mint":mint})
    def close(a,b):
        return a is not None and b is not None and math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-7)
    canonical={v[0] for v in db.execute("SELECT mint FROM lifecycle_registry WHERE registration_cursor<=?",(cursor,))}
    source_cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    base,bhash=db.execute("SELECT baseline_cursor,baseline_hash FROM risk_evidence_meta WHERE id=1").fetchone()
    legacy_high=db.execute("SELECT coalesce(max(id),0) FROM legacy.receipts").fetchone()[0]
    def receipt_hash(n):
        if n==0:return None
        table="legacy.receipts" if n<=legacy_high else "live.location"
        v=db.execute("SELECT sha256 FROM "+table+" WHERE id=?",(n,)).fetchone()
        return v[0] if v else None
    check(base==r["baselineCursor"] and bhash==r["baselineHash"] and receipt_hash(base)==bhash,"baselineHash")
    check(source_cursor>=cursor>=base and receipt_hash(cursor)==r["checkpointHash"] and r["checkpointHash"] is not None,"checkpointHash")
    check(db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]>=rowid,"rowidBoundary")
    seen=set();counts=collections.Counter();risks=collections.Counter();active=0;witnesses=0
    for mint,decision,evidence in sh.execute("SELECT mint,decision,evidence FROM current"):
        d=json.loads(decision);e=json.loads(evidence);f=e["features"]
        seen.add(mint);counts[d["priority"]]+=1;risks[e["risk"]]+=1;active+=f["trades5m"]>0
        check(d["asOfMs"]==at and d["mint"]==e["mint"]==mint,"snapshotIdentity",mint)
        check(d["priority"] in ("P0","P1","P2","P3","P4") and not d["retirementAuthorized"] and not d["resourceChangeApplied"] and not e["rugConfirmed"],"noEnforcement",mint)
        check(not d["reviewHold"] or d["priority"] in ("P0","P2"),"reviewHold",mint)
        check(not d["reactivationObserved"] or (d["priority"] in ("P0","P1","P2") and f["trades5m"]>0),"reactivation",mint)
        check(d["priority"] not in ("P3","P4") or (f["trades5m"]==0 and e["lastTradeAtMs"] is not None and not e["riskFlags"]),"passiveEvidence",mint)
        v=db.execute("""SELECT count(*),count(DISTINCT wallet),count(DISTINCT CASE WHEN side='buy' THEN wallet END),
          coalesce(sum(usd),0),count(*)-count(usd),count(DISTINCT CAST((?-chain_at)/1000 AS INTEGER)),
          coalesce(sum(CASE WHEN side='buy' THEN usd ELSE 0 END),0),coalesce(sum(CASE WHEN side='sell' THEN usd ELSE 0 END),0),
          count(CASE WHEN usd<1 THEN 1 END) FROM trade WHERE mint=? AND chain_at>? AND chain_at<=? AND rowid<=?""",(at,mint,at-300000,at,rowid)).fetchone()
        prior=db.execute("SELECT count(*) FROM trade WHERE mint=? AND chain_at>? AND chain_at<=? AND rowid<=?",(mint,at-600000,at-300000,rowid)).fetchone()[0]
        returning=db.execute("""SELECT count(*) FROM (SELECT DISTINCT wallet FROM trade WHERE mint=:mint AND chain_at>:boundary AND chain_at<=:at AND rowid<=:watermark
          INTERSECT SELECT DISTINCT wallet FROM trade WHERE mint=:mint AND chain_at>:prior AND chain_at<=:boundary AND rowid<=:watermark)""",
          {"mint":mint,"boundary":at-300000,"at":at,"prior":at-600000,"watermark":rowid}).fetchone()[0]
        last=db.execute("SELECT max(chain_at) FROM trade WHERE mint=? AND chain_at<=? AND rowid<=?",(mint,at,rowid)).fetchone()[0]
        check((f["trades5m"],f["wallets5m"],f["buyers5m"],f["unpriced5m"],f["activeSeconds5m"],f["dustTrades5m"])==(v[0],v[1],v[2],v[4],v[5],v[8]),"activityCounts",mint)
        check(close(f["pricedVolume5m"],v[3]) and close(f["buyUsd5m"],v[6]) and close(f["sellUsd5m"],v[7]),"volume",mint)
        check((f["fullyPricedVolume5m"] is None if v[4] else close(f["fullyPricedVolume5m"],v[3])) and f["priorTrades5m"]==prior and f["returningWallets5m"]==returning and close(f["tradeRateDelta5m"],(v[0]-prior)/300),"comparisons",mint)
        check(last==e["lastTradeAtMs"] and e["silenceMs"]==(None if last is None else at-last),"silence",mint)
        for k,col in (("priceCollapse","price_quote"),("curveReserve","quote_reserve")):
            w=e[k]
            if w is None:continue
            witnesses+=1
            sql="SELECT mint,pair,quote_symbol,price_kind,chain_at,receipt_id,"+col+" FROM trade WHERE key=? AND rowid<=?"
            p=db.execute(sql,(w["peakEvent"],rowid)).fetchone();q=db.execute(sql,(w["troughEvent"],rowid)).fetchone()
            check(bool(p and q and p[:4]==q[:4] and p[0]==mint and p[1]==w["pair"] and p[4]<q[4]<=at and p[5]==w["peakReceipt"] and q[5]==w["troughReceipt"] and p[6] is not None and p[6]>0 and q[6] is not None and close(w["drop"],max(0,1-q[6]/p[6]))),"priceReserveWitness",mint)
        w=e["dualVault"]
        if w is not None:
            witnesses+=1
            sql="SELECT mint,pool,quote,slot,received,base_raw,quote_raw FROM vault_history WHERE receipt_id=? AND receipt_id<=?"
            p=db.execute(sql,(w["beforeReceipt"],cursor)).fetchone();q=db.execute(sql,(w["afterReceipt"],cursor)).fetchone()
            check(bool(p and q and p[:3]==q[:3] and p[0]==mint and p[1]==w["pair"] and p[3]<q[3] and p[4]<q[4]<=at and int(p[5])>0 and int(p[6])>0 and close(w["jointDrop"],min(max(0,1-int(q[5])/int(p[5])),max(0,1-int(q[6])/int(p[6]))))),"vaultWitness",mint)
        ce=e["creatorEvidence"]
        if ce["creator"] is not None:
            creator=db.execute("""SELECT count(*),coalesce(sum(usd),0),count(*)-count(usd),
                count(CASE WHEN chain_at>=? AND chain_at<=?+60000 THEN 1 END)
                FROM trade WHERE mint=? AND wallet=? AND side='sell' AND chain_at>? AND chain_at<=? AND rowid<=?""",
                (e["launchAtMs"],e["launchAtMs"],mint,ce["creator"],at-r["horizonMs"],at,rowid)).fetchone()
            check(ce["creatorSellObservations"]==creator[0] and close(ce["creatorObservedSellUsd"],creator[1]) and ce["creatorUnpricedSells"]==creator[2] and ce["creatorSellsFirstMinuteObserved"]==(None if e["launchAtMs"] is None else creator[3]),"creatorWitness",mint)
            if ce["creatorFirstSellEvent"] is not None:
                first=db.execute("SELECT mint,wallet,side,receipt_id FROM trade WHERE key=? AND rowid<=?",(ce["creatorFirstSellEvent"],rowid)).fetchone()
                check(first==(mint,ce["creator"],"sell",ce["creatorFirstSellReceipt"]),"creatorFirstSell",mint)
        dd=e["priceCollapse"];cr=e["curveReserve"];dv=e["dualVault"]
        expected=[]
        if dd and dd["drop"]>=.8:expected.append("OBSERVED_SEVERE_PRICE_COLLAPSE")
        if cr and cr["drop"]>=.8:expected.append("OBSERVED_CURVE_QUOTE_RESERVE_DECLINE")
        if dv and dv["jointDrop"]>=.5:expected.append("OBSERVED_DUAL_VAULT_DECLINE")
        check(expected==e["riskFlags"],"riskFlags",mint)
    check(seen==canonical and len(seen)==r["registryTokens"],"registryCompleteness")
    check(dict(counts)==r["priorityCounts"] and dict(risks)==r["riskCounts"] and active==r["activeTokens"],"populationReconciliation")
    check(not any(r[k] for k in ("coverageComplete","executionReady","enforcementEnabled","retirementEnabled")),"reportScope")
    n,missing=db.execute("""SELECT count(*),count(CASE WHEN NOT EXISTS(SELECT 1 FROM live.location l WHERE l.id=v.receipt_id)
      AND NOT EXISTS(SELECT 1 FROM legacy.receipts l WHERE l.id=v.receipt_id) THEN 1 END) FROM vault_history v WHERE receipt_id<=?""",(cursor,)).fetchone()
    check(missing==0,"vaultReceiptExistence")
    anchors=0
    for mint,encoded in sh.execute("SELECT mint,evidence FROM milestone_observations"):
        anchors+=1;m=json.loads(encoded)
        v=db.execute("SELECT mint,pair,quote_symbol,price_kind,price_quote,usd,quote_raw,receipt_id FROM trade WHERE key=?",(m["anchorEvent"],)).fetchone()
        ok=False
        if v and v[5] is not None and int(v[6])>0 and v[2] in ("SOL","USDC"):
            fdv=v[4]*v[5]/(int(v[6])/10**(9 if v[2]=="SOL" else 6))*int(m["launchSupplyRaw"])/1e6
            ok=v[:4]==(mint,m["pair"],m["quote"],m["priceKind"]) and v[7]==m["anchorReceipt"] and close(fdv,m["anchorFdvUsd"]) and fdv>=m["thresholdUsd"]-1e-7
        check(ok,"milestoneAnchor",mint)
    scans=sh.execute("SELECT count(*) FROM scans").fetchone()[0]
    return {"phase":"RUST.6I-SHADOW","passed":not errors,"scanId":scan,"populationCompared":len(seen),"scans":scans,
        "vaultReceipts":n,"milestoneAnchorsCompared":anchors,"riskWitnessesCompared":witnesses,
        "mismatchCounts":dict(errors),"examples":examples,"priorityCounts":dict(counts),"riskCounts":dict(risks),
        "coverageComplete":False,"enforcementReady":False,"fullOperationalAcceptance":False,
        "limitations":["Witness values checked, not full extrema search, raw account redecoding or causal survival estimation.",
            "No confirmed rug attribution; longer shadow observation and concurrent performance regression required."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--shadow-dir",type=Path,required=True);p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    with contextlib.closing(sqlite3.connect(uri(a.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db,contextlib.closing(sqlite3.connect(uri(a.shadow_dir/"shadow.sqlite"),uri=True,timeout=5)) as sh:
        db.execute("ATTACH DATABASE ? AS legacy",(uri(a.directory/"meme-rust-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS live",(uri(a.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");sh.execute("PRAGMA query_only=ON")
        sh.execute("BEGIN");db.execute("BEGIN")
        report=audit(db,sh);db.rollback();sh.rollback()
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2,allow_nan=False))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
