#!/usr/bin/env python3
"""Independent RUST.6R retrospective study audit. Does not enable enforcement."""
import argparse
import collections
import contextlib
import json
import math
from pathlib import Path
import sqlite3

def ro(path):
    if not path.is_file() or path.is_symlink():raise ValueError("unsafe database path")
    return path.resolve().as_uri()+"?mode=ro"

def verify(db,report):
    at=report["asOfMs"];cursor=report["projectionCursor"];rid=report["canonicalRowid"]
    errors=collections.Counter();examples=[];samples=0;outcomes=0;witnesses=0;recoveries=0;concentrations=0;recovery_counts=collections.Counter()
    def check(ok,k,mint=None):
        if not ok:
            errors[k]+=1
            if len(examples)<30:examples.append({"kind":k,"mint":mint})
    def close(a,b):
        return a is not None and b is not None and math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-7)
    high=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    ref=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if ref is None:ref=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    check(high>=cursor and ref is not None and ref[0]==report["checkpointHash"],"checkpoint")
    check(db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]>=rid,"watermark")
    check(report["phase"]=="RUST.6R" and not any(report[k] for k in ("coverageComplete","fraudLabelsValidated","executionReady","retirementAuthorized")),"scope")
    # Independently reconstruct the launch membership at the recorded cursor.
    creation=db.execute("""SELECT key,receipt_id,chain_at,received,json_extract(body,'$.fields.mint'),json_extract(body,'$.fields.creator')
        FROM event WHERE state='IDENTITY' AND program='pumpfun' AND name='CreateEvent' AND receipt_id<=? AND received<=? ORDER BY receipt_id,key""",(cursor,at))
    first={};conflict=set()
    for r in creation:
        if not r[4] or not r[5]:continue
        if r[4] in first and first[r[4]][5]!=r[5]:conflict.add(r[4])
        first.setdefault(r[4],r)
    selected={m for m,r in first.items() if m not in conflict and at-report["studyHours"]*3600000<=r[3]<=at}
    seen=set();cohorts=collections.Counter();rc=collections.Counter();lc=collections.Counter()
    for ep in report["episodes"]:
        l=ep["launch"];m=l["mint"];seen.add(m);c=l["creator"]
        check(first.get(m)==(l["key"],l["receipt_id"],l["chain_at"],l["received"],m,c) and m not in conflict,"launchWitness",m)
        prior=[r for k,r in first.items() if k not in conflict and r[5]==c and r[1]<l["receipt_id"] and r[3]<l["received"]]
        check(len(prior)==ep["priorObservedCreatorLaunches"],"priorCreatorHistory",m)
        check(len(ep["priorLaunchWitnesses"])==min(20,len(prior)) and ep["priorLaunchWitnessesTruncated"]==(len(prior)>20),"priorWitnessCount",m)
        check(all(first.get(w["mint"]) in prior and first[w["mint"]][:2]==(w["event"],w["receiptId"]) for w in ep["priorLaunchWitnesses"]),"priorWitness",m)
        def capital(f,end):
            nonlocal concentrations
            r=db.execute("""SELECT count(*),count(DISTINCT wallet),count(DISTINCT CASE WHEN side='sell' THEN wallet END),
                count(CASE WHEN wallet=? AND side='sell' THEN 1 END),count(CASE WHEN wallet=? AND side='buy' THEN 1 END),
                coalesce(sum(CASE WHEN wallet=? AND side='sell' THEN usd END),0),count(CASE WHEN wallet=? AND side='sell' AND usd IS NULL THEN 1 END)
                FROM trade WHERE mint=? AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=?""",(c,c,c,c,m,l["chain_at"],end,end,rid)).fetchone()
            check((f["trades"],f["wallets"],f["sellWallets"],f["creatorSells"],f["creatorBuys"],f["creatorUnpricedSells"])==(*r[:5],r[6]) and close(f["creatorSellUsdObserved"],r[5]),"capitalCounts",m)
            raw={}
            for side,q,a in db.execute("SELECT side,quote_symbol,quote_raw FROM trade WHERE mint=? AND wallet=? AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=?",(m,c,l["chain_at"],end,end,rid)):
                vals=raw.setdefault(q,[0,0]);vals[side=="sell"]+=int(a)
            check(f["creatorRawByQuote"]=={k:{"buyRaw":str(v[0]),"sellRaw":str(v[1]),"netSellRaw":str(v[1]-v[0])} for k,v in raw.items()},"rawCapital",m)
            sales=db.execute("""SELECT wallet,coalesce(sum(usd),0),count(*)-count(usd)
                FROM trade WHERE mint=? AND side='sell' AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=? GROUP BY wallet""",
                (m,l["chain_at"],end,end,rid)).fetchall()
            total=sum(v[1] for v in sales)
            hhi=sum((v[1]/total)**2 for v in sales) if total>0 else None
            share=max(v[1] for v in sales)/total if total>0 else None
            same=db.execute("""SELECT coalesce(max(n),0) FROM (SELECT count(DISTINCT wallet) AS n FROM trade
                WHERE mint=? AND side='sell' AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=? GROUP BY chain_at/1000)""",
                (m,l["chain_at"],end,end,rid)).fetchone()[0]
            check(close(f["pricedSellUsd"],total) and f["unpricedSells"]==sum(v[2] for v in sales)
                and (f["sellWalletHhi"] is None if hhi is None else close(f["sellWalletHhi"],hhi))
                and (f["largestWalletPricedSellShare"] is None if share is None else close(f["largestWalletPricedSellShare"],share))
                and f["maxDistinctSameSecondSellers"]==same and not f["walletLinksVerified"],"sellConcentration",m)
            concentrations+=1
        capital(ep["capital"],at)
        dd=ep["drawdown"];rr=ep["riskReview"];rc[rr["classification"]]+=1
        check(not rr["fraudConfirmed"] and not rr["retirementAuthorized"],"riskScope",m)
        if dd:
            witnesses+=1
            a=db.execute("SELECT mint,pair,quote_symbol,price_kind,chain_at,price_quote,receipt_id FROM trade WHERE key=? AND rowid<=?",(dd["peakEvent"],rid)).fetchone()
            b=db.execute("SELECT mint,pair,quote_symbol,price_kind,chain_at,price_quote,receipt_id FROM trade WHERE key=? AND rowid<=?",(dd["troughEvent"],rid)).fetchone()
            check(bool(a and b and a[:4]==b[:4] and a[0]==m and list(a[1:4])==dd["series"] and a[4]<b[4]<=at and close(dd["drop"],1-b[5]/a[5]) and a[6]==dd["peakReceipt"] and b[6]==dd["troughReceipt"]),"drawdownWitness",m)
        rec=ep["recovery"]
        if dd is None or dd["drop"]<.8:
            check(rec is None,"recoveryEligibility",m)
        else:
            recoveries+=1
            end=dd["troughAtMs"]+900000
            params=(m,*dd["series"],dd["troughAtMs"],end,at,at,rid)
            best=db.execute("""SELECT key,price_quote FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind=?
                AND chain_at>? AND chain_at<=? AND chain_at<=? AND received<=? AND rowid<=?
                ORDER BY price_quote DESC,chain_at,slot,receipt_id,ordinal,key LIMIT 1""",params).fetchone()
            follow=bool(db.execute("""SELECT EXISTS(SELECT 1 FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind=?
                AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=?)""",(m,*dd["series"],end,at,at,rid)).fetchone()[0])
            half=bool(best and best[1]>=.5*dd["peak"]);double=bool(best and best[1]>=2*dd["trough"])
            check(isinstance(rec,dict) and rec["bestEvent"]==(best[0] if best else None)
                and (close(rec["bestMark"],best[1]) if best else rec["bestMark"] is None)
                and rec["recoveredHalfPeakObserved"]==half and rec["doubledTroughObserved"]==double
                and rec["followupAtOrBeyond15m"]==follow and rec["windowElapsed"]==(at>=end) and not rec["coverageComplete"],"recoveryOutcome",m)
            recovery_counts["HALF_PEAK_RECOVERY_OBSERVED" if half else "NO_HALF_PEAK_WITH_FOLLOWUP" if follow else "CENSORED"]+=1
            recovery_counts["DOUBLED_TROUGH_OBSERVED"]+=double
        for sample in ep["landmarks"]:
            samples+=1;end=sample["cutoffMs"]
            check(end==l["received"]+sample["landmarkMs"]<=at and sample["landmarkMs"] in (5000,15000,30000,60000),"landmarkClock",m)
            capital(sample["features"],end)
            for o in sample["seriesOutcomes"]:
                outcomes+=1;k=o["series"]
                a=db.execute("""SELECT key,receipt_id,price_quote FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind=?
                  AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=? ORDER BY chain_at DESC,slot DESC,receipt_id DESC,ordinal DESC,key DESC LIMIT 1""",(m,*k,l["chain_at"],end,end,rid)).fetchone()
                check(bool(a and a[:2]==(o["anchorEvent"],o["anchorReceipt"]) and close(a[2],o["anchorMark"])),"landmarkAnchor",m)
                params=(m,*k,end,end+300000,at,at,rid)
                b=db.execute("""SELECT price_quote,key FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind=? AND chain_at>?
                   AND chain_at<=? AND chain_at<=? AND received<=? AND rowid<=? ORDER BY price_quote,chain_at,slot,receipt_id,ordinal,key LIMIT 1""",params).fetchone()
                follow=db.execute("""SELECT EXISTS(SELECT 1 FROM trade WHERE mint=? AND pair=? AND quote_symbol=? AND price_kind=?
                   AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=?)""",(m,*k,end+300000,at,at,rid)).fetchone()[0]
                expected="COLLAPSE_OBSERVED" if b and b[0]<=.2*o["anchorMark"] else "NO_COLLAPSE_OBSERVED_WITH_FOLLOWUP" if follow else "CENSORED"
                check(o["outcome"]==expected and (o["troughEvent"] is None and o["troughMark"] is None if b is None else o["troughEvent"]==b[1] and close(o["troughMark"],b[0])),"landmarkOutcome",m)
                lc[(sample["landmarkMs"],o["outcome"],sample["preexistingSevereCollapse"])]+=1
                if not sample["preexistingSevereCollapse"]:cohorts[(sample["landmarkMs"],"CREATOR_SELL_OBSERVED" if sample["features"]["creatorSells"] else "NO_CREATOR_SELL_OBSERVED",o["outcome"])]+=1
    check(seen==selected and len(seen)==len(report["episodes"]),"populationMembership")
    check(dict(rc)==report["riskReviewCounts"],"riskCounts")
    check(lc==collections.Counter({(x["landmarkMs"],x["outcome"],x["alreadyCollapsed"]):x["seriesCount"] for x in report["landmarkCounts"]}),"landmarkReconciliation")
    check(cohorts==collections.Counter({(x["landmarkMs"],x["cohort"],x["outcome"]):x["seriesCount"] for x in report["creatorSellLandmarkCohorts"]}),"cohortReconciliation")
    liq=report["liquidity"];n=0
    for v in liq["events"]:
        n+=1;e=v["event"];ref=db.execute("SELECT sha256 FROM live.location WHERE id=?",(v["receiptId"],)).fetchone()
        p=db.execute("SELECT mint,quote FROM pool WHERE address=?",(e["pool"],)).fetchone()
        check(ref is not None and ref[0]==v["receiptHash"] and v["receiptId"]<=cursor and p==(v["mint"],v["quoteMint"]) and not v["fraudConfirmed"],"liquidityReference",v["mint"])
    unmapped=liq.get("unmappedWitnesses",[]);unmapped_count=0;later_mapped=0
    if liq["provided"]:
        check(len(unmapped)==liq["unmappedEvents"] and len(liq["events"])+len(unmapped)+liq["duplicateEvents"]==liq["summary"]["liquidityEvents"],"liquidityPopulation")
        check(liq["allDecodedWithdrawals"]==sum(v["event"]["kind"]=="WITHDRAW" for v in liq["events"]+unmapped) and liq["allDecodedDeposits"]==sum(v["event"]["kind"]=="DEPOSIT" for v in liq["events"]+unmapped),"liquidityKindCounts")
    for v in unmapped:
        unmapped_count+=1;e=v["event"]
        ref=db.execute("SELECT sha256 FROM live.location WHERE id=?",(v["receiptId"],)).fetchone()
        check(ref is not None and ref[0]==v["receiptHash"] and liq["summary"]["after"]<v["receiptId"]<=liq["summary"]["through"]<=cursor and v["mint"] is None and v["quoteMint"] is None and v["mappingStatus"]=="UNMAPPED_AT_SNAPSHOT" and not v["fraudConfirmed"],"unmappedLiquidityReference")
        later_mapped+=db.execute("SELECT EXISTS(SELECT 1 FROM pool WHERE address=?)",(e["pool"],)).fetchone()[0]
    targets={v["event"]["pool"] for v in unmapped};diagnostics=liq.get("unmappedPoolDiagnostics",[])
    check({v["pool"] for v in diagnostics}==targets and len(diagnostics)==len(targets),"unmappedPoolMembership")
    for d in diagnostics:
        for w in d["nativeCreationCandidates"]:
            r=db.execute("SELECT receipt_id,slot,program,name,body FROM event WHERE key=? AND receipt_id<=?",(w["eventKey"],cursor)).fetchone()
            f=json.loads(r[4])["fields"] if r else {}
            check(bool(r and r[:4]==(w["receiptId"],w["slot"],"pumpswap","CreatePoolEvent") and f.get("pool")==d["pool"] and f.get("base_mint")==w["baseMintCandidate"] and f.get("quote_mint")==w["quoteMintCandidate"] and f.get("creator")==w["poolCreatorCandidate"]),"poolCreationWitness")
    return {"phase":"RUST.6R.10","passed":not errors and bool(seen) and samples>0 and outcomes>0,
        "launchesCompared":len(seen),"landmarksCompared":samples,"seriesOutcomesCompared":outcomes,"drawdownWitnessesCompared":witnesses,
        "recoveryOutcomesCompared":recoveries,"recoveryCounts":dict(recovery_counts),"concentrationsCompared":concentrations,
        "liquidityReferencesCompared":n,"unmappedLiquidityReferencesCompared":unmapped_count,"unmappedNowMapped":later_mapped,
        "liquidityAttributionComplete":bool(liq.get("provided") and n>0 and unmapped_count==0),"mismatchCounts":dict(errors),"examples":examples,
        "coverageComplete":False,"enforcementReady":False,"fullOperationalAcceptance":False,
        "limitations":["Does not verify maximum drawdown search, native invocation scope, or predictive utility; recovery extrema and priced sell concentration checked independently.",
            "Retrospective parity is not permission for automated retirement."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args()
    with contextlib.closing(sqlite3.connect(ro(a.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        for name,file in (("legacy","meme-rust-v1.sqlite"),("live","meme-live-locator-v1.sqlite")):db.execute("ATTACH DATABASE ? AS "+name,(ro(a.directory/file),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN");r=verify(db,json.loads(a.research.read_text()));db.rollback()
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as f:json.dump(r,f,indent=2,allow_nan=False)
    print(json.dumps(r,indent=2));return 0 if r["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
