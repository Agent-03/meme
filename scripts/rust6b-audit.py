#!/usr/bin/env python3
"""RUST.6B: independent canonical activity parity and retrospective distribution research."""
import argparse
import collections
import contextlib
import json
import math
from pathlib import Path
import sqlite3
import statistics
import time
import urllib.parse
import urllib.request

WINDOWS={"1s":1000,"5s":5000,"15s":15000,"30s":30000,"1m":60000,"5m":300000,"15m":900000,"30m":1800000,"1h":3600000}
BASE="http://127.0.0.1:8788/api/mi/lifecycle/activity"
def open_db(directory):
    path=directory/"meme-token-v1.sqlite"
    if not path.is_file() or path.is_symlink():
        raise ValueError("unsafe canonical database path")
    db=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0] not in (5,6):
        db.close()
        raise ValueError("unsupported canonical schema")
    return db

def reference(rows,asof,span):
    cur=[r for r in rows if asof-span<r["chain_at"]<=asof]
    prev=[r for r in rows if asof-2*span<r["chain_at"]<=asof-span]
    buys=[r for r in cur if r["side"]=="buy"]
    sells=[r for r in cur if r["side"]=="sell"]
    bw={r["wallet"] for r in buys};sw={r["wallet"] for r in sells}
    wallets=bw|sw;pw={r["wallet"] for r in prev}
    def amounts(rs):
        return [r["usd"] for r in rs if r["usd"] is not None]
    b=amounts(buys);s=amounts(sells);p=amounts(prev)
    missing=len(cur)-len(b)-len(s);pm=len(prev)-len(p)
    buy=sum(b);sell=sum(s);total=buy+sell
    volume=total if not missing else None
    prior=sum(p) if not pm else None
    flow={}
    for r in cur:
        f=flow.setdefault(r["quote_symbol"],{"buys":0,"sells":0,"buyQuoteRaw":0,"sellQuoteRaw":0,"buyBaseRaw":0,"sellBaseRaw":0})
        side=r["side"]
        f[side+"s"]+=1
        f[side+"QuoteRaw"]+=int(r["quote_raw"])
        f[side+"BaseRaw"]+=int(r["base_raw"])
    for f in flow.values():
        for k in f:
            if k.endswith("Raw"):
                f[k]=str(f[k])
    series={(r["pair"],r["quote_symbol"],r["price_kind"]) for r in cur}
    comparable=len(series)==1 and all(math.isfinite(r["price_quote"]) and r["price_quote"]>0 for r in cur)
    marks=[r["price_quote"] for r in cur] if comparable else []
    pair,quote,kind=next(iter(series)) if comparable else (None,None,None)
    change=(marks[-1]/marks[0]-1)*100 if len(marks)>1 else None
    sd=statistics.stdev([math.log(y)-math.log(x) for x,y in zip(marks,marks[1:])]) if len(marks)>=3 else None
    buckets=len({(asof-r["chain_at"])//1000 for r in cur})
    sec=span/1000
    return {"spanMs":span,"trades":len(cur),"buys":len(buys),"sells":len(sells),"tradesPerSecond":len(cur)/sec,
        "priorTrades":len(prev),"tradeRateDeltaPerSecond":(len(cur)-len(prev))/sec,
        "tradeRateRatio":len(cur)/len(prev) if prev else None,
        "uniqueWallets":len(wallets),"uniqueBuyers":len(bw),"uniqueSellers":len(sw),"walletsOnBothSides":len(bw&sw),
        "priorUniqueWallets":len(pw),"returningWallets":len(wallets&pw),"newToPriorWindowWallets":len(wallets-pw),
        "walletRetention":len(wallets&pw)/len(pw) if pw else None,
        "unpricedTrades":missing,"priorUnpricedTrades":pm,"observedBuyUsd":buy,"observedSellUsd":sell,"observedVolumeUsd":total,
        "buyUsd":buy if not missing else None,"sellUsd":sell if not missing else None,"volumeUsd":volume,
        "netUsd":buy-sell if not missing else None,"priorVolumeUsd":prior,
        "volumeDeltaUsd":volume-prior if volume is not None and prior is not None else None,
        "volumeRatio":volume/prior if volume is not None and prior is not None and prior>0 else None,
        "tradesUnder1Usd":sum(v<1 for v in b+s),"tradesUnder5Usd":sum(v<5 for v in b+s),
        "buysAtLeast5Usd":sum(v>=5 for v in b),"sellsAtLeast5Usd":sum(v>=5 for v in s),
        "activeOneSecondBuckets":buckets,"observedSecondFraction":buckets/sec,
        "maxObservedIntertradeGapMs":max((y["chain_at"]-x["chain_at"] for x,y in zip(cur,cur[1:])),default=None),
        "byQuote":flow,"price":{"samples":len(cur),"seriesComparable":comparable,"pair":pair,"quoteSymbol":quote,"priceKind":kind,
            "firstMark":marks[0] if marks else None,"lastMark":marks[-1] if marks else None,
            "lowMark":min(marks) if marks else None,"highMark":max(marks) if marks else None,
            "changePct":change,"logReturnStddev":sd,"orderingVerified":False}}

def equal(actual,want):
    if isinstance(want,dict):
        return isinstance(actual,dict) and actual.keys()==want.keys() and all(equal(actual[k],v) for k,v in want.items())
    if isinstance(want,bool):
        return actual is want
    if isinstance(want,float):
        return isinstance(actual,(int,float)) and not isinstance(actual,bool) and math.isclose(actual,want,rel_tol=1e-9,abs_tol=1e-7)
    return actual==want

def compare(db,response):
    asof=response["asOfMs"];watermark=response["canonicalRowid"];cursor=response["projectionCursor"]
    mismatches=[];checked=0;trades=0
    def check(path,got,want):
        if not equal(got,want):
            mismatches.append({"field":path,"actual":got,"expected":want})
    # Canonical rows are append-only; a recovered older event can have a
    # higher rowid than the endpoint snapshot and must not enter this test.
    db.execute("BEGIN")
    try:
        current=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        check("cursorNotAhead",current>=cursor,True)
        check("watermarkNotAhead",db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]>=watermark,True)
        check("scope",response["scope"],"OBSERVED_CANONICAL_ACTIVITY")
        check("coverageComplete",response["coverageComplete"],False)
        check("executionReady",response["executionReady"],False)
        check("monitoringClassificationEnabled",response["monitoringClassificationEnabled"],False)
        for token in response["tokens"]:
            mint=token["mint"]
            rows=db.execute("""SELECT chain_at,wallet,side,quote_symbol,pair,price_kind,price_quote,usd,quote_raw,base_raw
                FROM trade WHERE mint=? AND chain_at>? AND chain_at<=? AND rowid<=?
                ORDER BY chain_at,slot,receipt_id,ordinal,key""",(mint,asof-7200000,asof,watermark)).fetchall()
            last=db.execute("SELECT max(chain_at) FROM trade WHERE mint=? AND chain_at<=? AND rowid<=?",(mint,asof,watermark)).fetchone()[0]
            reg=db.execute("SELECT registered_at_ms,registration_cursor,monitoring_state FROM lifecycle_registry WHERE mint=?",(mint,)).fetchone()
            check(mint+".registered",reg is not None and reg["registration_cursor"]<=cursor,True)
            if reg is not None:
                check(mint+".registeredAtMs",token["registeredAtMs"],reg["registered_at_ms"])
                check(mint+".registrationCursor",token["registrationCursor"],reg["registration_cursor"])
            state="NO_CANONICAL_TRADE_OBSERVED" if last is None else ("TRADES_OBSERVED_LAST_5M" if last>asof-300000 else "NO_TRADES_OBSERVED_5M" if last>asof-3600000 else "NO_TRADES_OBSERVED_1H")
            check(mint+".lastObservedTradeAtMs",token["lastObservedTradeAtMs"],last)
            check(mint+".observedTradeSilenceMs",token["observedTradeSilenceMs"],None if last is None else asof-last)
            check(mint+".observationState",token["observationState"],state)
            check(mint+".monitoringState",token["monitoringState"],"UNCLASSIFIED")
            check(mint+".retirementEligible",token["retirementEligible"],False)
            check(mint+".coverageComplete",token["coverageComplete"],False)
            check(mint+".windowKeys",sorted(token["windows"]),sorted(WINDOWS))
            for k,span in WINDOWS.items():
                want=reference(rows,asof,span);got=token["windows"].get(k,{})
                check(mint+"."+k+".keys",sorted(got),sorted(want))
                for field,value in want.items():
                    check(mint+"."+k+"."+field,got.get(field),value)
                checked+=1
            trades+=len(rows)
        check("rowsRead",response["rowsRead"],trades)
        check("rowBudgetRespected",trades<=response["rowBudget"],True)
    finally:
        db.rollback()
    return {"windowsCompared":checked,"rowsCompared":trades,"mismatches":mismatches,"passed":checked>0 and not mismatches}

def sample_mints(db,n):
    # Stratified by observed recency, not selected solely from successful tokens.
    at=int(time.time()*1000)
    selected={}
    queries={
        "recent":"SELECT r.mint FROM lifecycle_registry r JOIN token t ON t.mint=r.mint WHERE EXISTS(SELECT 1 FROM trade v WHERE v.mint=r.mint AND v.chain_at>?) ORDER BY t.last_seen DESC,r.mint LIMIT ?",
        "older":"SELECT r.mint FROM lifecycle_registry r JOIN token t ON t.mint=r.mint WHERE EXISTS(SELECT 1 FROM trade v WHERE v.mint=r.mint) AND NOT EXISTS(SELECT 1 FROM trade v WHERE v.mint=r.mint AND v.chain_at>?) ORDER BY t.last_seen DESC,r.mint LIMIT ?",
        "no_observed_trade":"SELECT r.mint FROM lifecycle_registry r WHERE NOT EXISTS(SELECT 1 FROM trade v WHERE v.mint=r.mint) ORDER BY r.mint LIMIT ?"
    }
    for category,sql in queries.items():
        args=(n,) if category=="no_observed_trade" else (at-300000,n)
        selected[category]=[r[0] for r in db.execute(sql,args)]
    return selected

def quantiles(values):
    values=sorted(values)
    if not values:
        return {"n":0,"min":None,"p25":None,"median":None,"p75":None,"p90":None,"p99":None,"max":None}
    def q(p):
        return values[max(0,math.ceil(p*len(values))-1)]
    return {"n":len(values),"min":values[0],"p25":q(.25),"median":q(.5),"p75":q(.75),"p90":q(.9),"p99":q(.99),"max":values[-1]}

def research(db):
    # Single consistent retrospective population snapshot. Late recovery may
    # contribute older trades; this is NOT a causal historical backtest.
    started=time.monotonic()
    db.execute("BEGIN")
    try:
        cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        rowid=db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]
        at=int(time.time()*1000)
        rows=db.execute("""WITH recent AS (
            SELECT mint,count(*) AS n1h,
                sum(chain_at>?) AS n5m,sum(chain_at>?) AS n1m,
                sum(CASE WHEN chain_at>? THEN coalesce(usd,0) ELSE 0 END) AS priced5m,
                sum(CASE WHEN chain_at>? AND usd IS NULL THEN 1 ELSE 0 END) AS missing5m,
                count(DISTINCT CASE WHEN chain_at>? THEN wallet END) AS wallets5m
            FROM trade WHERE chain_at>? AND chain_at<=? AND rowid<=? GROUP BY mint)
            SELECT r.mint,(SELECT max(chain_at) FROM trade WHERE mint=r.mint AND chain_at<=? AND rowid<=?) AS last_trade,
                coalesce(n1h,0),coalesce(n5m,0),coalesce(n1m,0),coalesce(priced5m,0),coalesce(missing5m,0),coalesce(wallets5m,0)
            FROM lifecycle_registry r LEFT JOIN recent USING(mint)""",
            (at-300000,at-60000,at-300000,at-300000,at-300000,at-3600000,at,rowid,at,rowid)).fetchall()
        silences=[at-r[1] for r in rows if r[1] is not None]
        counts={"registryTokens":len(rows),"noCanonicalTradeObserved":sum(r[1] is None for r in rows),
            "observedTradeLast1m":sum(r[4]>0 for r in rows),"observedTradeLast5m":sum(r[3]>0 for r in rows),
            "observedTradeLast1h":sum(r[2]>0 for r in rows),"noTradeObservedLast1hWithHistory":sum(r[1] is not None and r[2]==0 for r in rows),
            "unpricedTradePresentLast5m":sum(r[6]>0 for r in rows)}
        # Population includes zero-trade tokens. Separate active subsets avoid
        # interpreting a population median of zero as a useful trading threshold.
        distributions={"observedSilenceMsKnownOnly":quantiles(silences),
            "trades1hAll":quantiles([r[2] for r in rows]),"trades5mAll":quantiles([r[3] for r in rows]),
            "trades5mObservedActiveOnly":quantiles([r[3] for r in rows if r[3]>0]),
            "trades1mAll":quantiles([r[4] for r in rows]),
            "observedPricedVolume5mActiveOnly":quantiles([r[5] for r in rows if r[3]>0]),
            "fullyPricedVolume5mActiveOnly":quantiles([r[5] for r in rows if r[3]>0 and r[6]==0]),
            "wallets5mActiveOnly":quantiles([r[7] for r in rows if r[3]>0])}
        return {"asOfMs":at,"projectionCursor":cursor,"canonicalRowid":rowid,"counts":counts,"distributions":distributions,
            "coverageComplete":False,"causalBacktest":False,"elapsedSeconds":time.monotonic()-started}
    finally:
        db.rollback()

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--per-stratum",type=int,default=5)
    p.add_argument("--research",action="store_true",help="also run retrospective full-registry distributions; may contend for disk")
    a=p.parse_args()
    if not 1<=a.per_stratum<=20 or a.output.exists():
        p.error("invalid sample size or existing output")
    started=time.monotonic()
    with contextlib.closing(open_db(a.directory)) as db:
        cohorts=sample_mints(db,a.per_stratum)
        reports=[];errors=[];query_times=[]
        for mint in dict.fromkeys(m for group in cohorts.values() for m in group):
            try:
                with urllib.request.urlopen(BASE+"?"+urllib.parse.urlencode({"mint":mint}),timeout=30) as response:
                    data=json.load(response)
                if data["phase"]!="RUST.6B" or [t["mint"] for t in data["tokens"]]!=[mint]:
                    raise ValueError("unexpected activity response")
                reports.append(compare(db,data));query_times.append(data["queryMs"])
            except (OSError,ValueError,KeyError,sqlite3.Error) as exc:
                errors.append({"mint":mint,"error":str(exc)})
        # Verify keyset listing independently of individual token lookups.
        page_checks=[]
        try:
            def page(after=None):
                query={"limit":3}
                if after is not None:
                    query["after"]=after
                with urllib.request.urlopen(BASE+"?"+urllib.parse.urlencode(query),timeout=30) as response:
                    return json.load(response)
            first=page()
            keys=[t["mint"] for t in first["tokens"]]
            page_checks.append(bool(keys) and keys==sorted(set(keys)) and len(keys)<=3)
            if first["nextAfter"] is not None:
                second=page(first["nextAfter"])
                more=[t["mint"] for t in second["tokens"]]
                page_checks.append(first["nextAfter"]==keys[-1] and bool(more) and more==sorted(set(more)) and all(k>keys[-1] for k in more))
        except (OSError,ValueError,KeyError) as exc:
            errors.append({"scope":"pagination","error":str(exc)})
            page_checks.append(False)
        checks={"liveResponsesAvailable":not errors and bool(reports),
            "keysetPagination":bool(page_checks) and all(page_checks),
            "recentCohortPresent":bool(cohorts["recent"]),"allWindowParity":bool(reports) and all(r["passed"] for r in reports),
            "allNineWindowsCompared":bool(reports) and all(r["windowsCompared"]==9 for r in reports)}
        retrospective=research(db) if a.research else None
    report={"phase":"RUST.6B","checks":checks,"passed":all(checks.values()),"cohorts":cohorts,
        "windowsCompared":sum(r["windowsCompared"] for r in reports),"mismatches":[m for r in reports for m in r["mismatches"]],
        "errors":errors,"queryMs":quantiles(query_times),"research":retrospective,"elapsedSeconds":time.monotonic()-started,
        "coverageComplete":False,"executionReady":False,
        "limitations":["Point-in-time canonical rows only; no proof of full market coverage or genuine participants.",
            "Prior/current intervals are disjoint; zero observations do not prove inactivity.",
            "Research distributions are retrospective at a current watermark; not causal estimates or retirement thresholds.",
            "Historical gap episodes and longitudinal threshold validation remain RUST.6H research."]}
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:
        json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2,allow_nan=False))
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())
