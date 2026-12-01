#!/usr/bin/env python3
"""RUST.6C–6I shadow lifecycle research. No writes to canonical storage."""
import argparse
import collections
import contextlib
import html
import fcntl
import json
import math
import os
from pathlib import Path
import sqlite3
import time
import urllib.request

PHASE="RUST.6C-SHADOW"
MILESTONES=(5000,10000,15000,30000,60000,100000)
FOLLOW=(300000,900000)
MAX_ROWS=1_000_000
WINDOW=300000
RULES="shadow-v1"
# Research alert thresholds, not empirically validated scam/trade rules.
DRAWDOWN=.80
RESERVE_DECLINE=.80
DUAL_VAULT_DECLINE=.50
def now():
    return time.time_ns()//1_000_000

def read_uri(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing or unsafe evidence path "+str(path))
    return path.resolve().as_uri()+"?mode=ro"

def source(directory):
    db=sqlite3.connect(read_uri(directory/"meme-token-v1.sqlite"),uri=True,timeout=5)
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:
        db.close()
        raise ValueError("canonical schema v6 required")
    return db

def health():
    def get(path):
        with urllib.request.urlopen("http://127.0.0.1:8788"+path,timeout=5) as response:
            return json.load(response)
    s=get("/api/mi/status");i=get("/api/mi/ingestion");h=get("/api/mi/hot-memory");idx=get("/api/mi/token-intelligence")
    return {"sampledAtMs":now(),"uptimeSeconds":s["uptimeSeconds"],"ready":s["collectionReady"] and s["tokenIndexHealthy"] and i["connected"] and h["healthy"] and h["seeded"],
            "projectionLag":idx["lagReceipts"],"projectionSampleAtMs":idx["snapshotAtMs"],"gaps":i["coverageGaps"],"lastGapAtMs":i.get("lastGapAtMs"),"capacityEvictions":h["capacityEvictions"],
            "lastMarketAtMs":i.get("lastMarketAtMs"),"coverageComplete":False}

def healthy_span(h,at,span):
    return bool(h["ready"] and h["capacityEvictions"]==0 and h["projectionLag"]<=5000 and 0<=at-h["projectionSampleAtMs"]<=5000 and h["uptimeSeconds"]*1000>=span
        and ((h["gaps"]==0 and h["lastGapAtMs"] is None) or (h["lastGapAtMs"] is not None and h["lastGapAtMs"]<=at-span))
        and h["lastMarketAtMs"] is not None and 0<=at-h["lastMarketAtMs"]<=5000
        and 0<=at-h["sampledAtMs"]<=10000)

def ratio_drop(peak,current):
    return max(0.,1-current/peak) if peak>0 else None

def peak_drawdown(rows):
    # Different pair/quote/mark types are deliberately never joined.
    series={};worst=None
    for r in rows:
        mark=r["price_quote"]
        if not math.isfinite(mark) or mark<=0:
            raise ValueError("invalid mark")
        key=(r["pair"],r["quote_symbol"],r["price_kind"])
        peak=series.get(key)
        if peak is None or mark>peak["price_quote"]:
            series[key]=r
            continue
        drop=ratio_drop(peak["price_quote"],mark)
        # Require strictly later chain timestamp, not invented intra-second order.
        if r["chain_at"]>peak["chain_at"] and (worst is None or drop>worst["drop"]):
            worst={"drop":drop,"pair":key[0],"quoteSymbol":key[1],"priceKind":key[2],
                   "peakReceipt":peak["receipt_id"],"troughReceipt":r["receipt_id"],"peakEvent":peak["key"],"troughEvent":r["key"],
                   "peakAtMs":peak["chain_at"],"troughAtMs":r["chain_at"],"peakMark":peak["price_quote"],"troughMark":mark}
    return worst

def reserve_evidence(rows,vaults):
    # Curve quote-reserve changes may simply be ordinary trades or migration.
    peaks={};curve=None
    for r in rows:
        amount=r["quote_reserve"]
        if r["price_kind"]!="CURVE_RESERVE_MARK" or amount is None or not math.isfinite(amount) or amount<0:
            continue
        key=(r["pair"],r["quote_symbol"])
        p=peaks.get(key)
        if p is None or amount>p["quote_reserve"]:
            peaks[key]=r
        elif r["chain_at"]>p["chain_at"] and p["quote_reserve"]>0:
            drop=ratio_drop(p["quote_reserve"],amount)
            if curve is None or drop>curve["drop"]:
                curve={"drop":drop,"pair":key[0],"quote":key[1],"peakReceipt":p["receipt_id"],"troughReceipt":r["receipt_id"],
                       "peakAtMs":p["chain_at"],"troughAtMs":r["chain_at"],"peakEvent":p["key"],"troughEvent":r["key"]}
    # Compare adjacent validated observations of the same vault pair in
    # increasing slot and receive time. No causal withdrawal instruction claimed.
    previous={};dual=None
    for v in vaults:
        key=(v["pool"],v["quote"])
        p=previous.get(key)
        if p is not None and (v["slot"]<=p["slot"] or v["received"]<=p["received"]):
            continue
        previous[key]=v
        if p is None:
            continue
        b,q=int(p["base_raw"]),int(p["quote_raw"])
        x,y=int(v["base_raw"]),int(v["quote_raw"])
        if min(b,q,x,y)<0:
            raise ValueError("negative vault balance")
        if b==0 or q==0:
            continue
        bd,qd=ratio_drop(b,x),ratio_drop(q,y)
        decline=min(bd,qd)
        if dual is None or decline>dual["jointDrop"]:
            dual={"jointDrop":decline,"baseDrop":bd,"quoteDrop":qd,"pair":key[0],"quote":key[1],
                  "beforeReceipt":p["receipt_id"],"afterReceipt":v["receipt_id"],"beforeSlot":p["slot"],"afterSlot":v["slot"],
                  "beforeAtMs":p["received"],"afterAtMs":v["received"],
                  "beforeBaseRaw":p["base_raw"],"afterBaseRaw":v["base_raw"],"beforeQuoteRaw":p["quote_raw"],"afterQuoteRaw":v["quote_raw"]}
    return curve,dual

def milestone_research(rows,supply,launch):
    # Launch-supply FDV only; never label it circulating market cap.
    # Trade USD notional provides the actual canonical oracle conversion.
    if not supply or launch is None:
        return []
    supply=int(supply)
    if supply<=0:
        return []
    series=collections.defaultdict(list)
    for r in rows:
        if r["chain_at"]<launch or r["usd"] is None or r["usd"]<=0 or int(r["quote_raw"])<=0:
            continue
        if r["quote_symbol"] not in ("SOL","USDC"):
            continue
        dec=9 if r["quote_symbol"]=="SOL" else 6
        fdv=r["price_quote"]*(r["usd"]/(int(r["quote_raw"])/10**dec))*supply/1e6
        if math.isfinite(fdv) and fdv>0:
            series[(r["pair"],r["quote_symbol"],r["price_kind"])].append((r,fdv))
    result=[]
    for (pair,quote,kind),marks in series.items():
        for threshold in MILESTONES:
            # Left-censor first observation already above milestone.
            crossing=next((j for j,(_,value) in enumerate(marks) if value>=threshold),None)
            if crossing is None:
                continue
            anchor,value=marks[crossing]
            outcomes={}
            for horizon in FOLLOW:
                end=anchor["chain_at"]+horizon
                future=[v for r,v in marks[crossing+1:] if anchor["chain_at"]<r["chain_at"]<=end]
                collapse=bool(future and min(future)<=value*(1-DRAWDOWN))
                reached=any(r["chain_at"]>=end for r,_ in marks[crossing+1:])
                outcomes[str(horizon)]={"observedCollapse":collapse,"followupObservedAtOrBeyondHorizon":reached,
                    "minObservedFdv":min(future,default=None),"outcome":"COLLAPSE_OBSERVED" if collapse else "NO_COLLAPSE_OBSERVED_WITH_FOLLOWUP" if reached else "CENSORED"}
            result.append({"thresholdUsd":threshold,"pair":pair,"quote":quote,"priceKind":kind,"anchorFdvUsd":value,
                "launchSupplyRaw":str(supply),"anchorReceipt":anchor["receipt_id"],"anchorEvent":anchor["key"],"anchorAtMs":anchor["chain_at"],
                "leftCensored":crossing==0 or marks[crossing-1][0]["chain_at"]==anchor["chain_at"],"outcomes":outcomes})
    return result

def features(rows,at):
    recent=[r for r in rows if at-WINDOW<r["chain_at"]<=at]
    prior=[r for r in rows if at-2*WINDOW<r["chain_at"]<=at-WINDOW]
    priced=[r for r in recent if r["usd"] is not None]
    usd=sum(r["usd"] for r in priced)
    missing=len(recent)-len(priced)
    return {"trades5m":len(recent),"priorTrades5m":len(prior),"wallets5m":len({r["wallet"] for r in recent}),
            "buyers5m":len({r["wallet"] for r in recent if r["side"]=="buy"}),
            "pricedVolume5m":usd,"unpriced5m":missing,"fullyPricedVolume5m":None if missing else usd,
            "activeSeconds5m":len({(at-r["chain_at"])//1000 for r in recent}),
            "buyUsd5m":sum(r["usd"] for r in priced if r["side"]=="buy"),
            "sellUsd5m":sum(r["usd"] for r in priced if r["side"]=="sell"),
            "dustTrades5m":sum(r["usd"]<1 for r in priced),
            "tradeRateDelta5m":(len(recent)-len(prior))/300,
            "returningWallets5m":len({r["wallet"] for r in recent}&{r["wallet"] for r in prior})}

def creator_evidence(rows,creator,launch,at):
    recent=[r for r in rows if at-WINDOW<r["chain_at"]<=at]
    sells=[r for r in recent if r["side"]=="sell"]
    priced=collections.defaultdict(float)
    for r in sells:
        if r["usd"] is not None:
            priced[r["wallet"]]+=r["usd"]
    total=sum(priced.values())
    exact=[r for r in rows if creator is not None and r["wallet"]==creator and r["side"]=="sell"]
    early=[r for r in exact if launch is not None and launch<=r["chain_at"]<=launch+60000]
    return {"creator":creator,"creatorSellObservations":len(exact) if creator else None,
        "creatorFirstSellReceipt":exact[0]["receipt_id"] if exact else None,
        "creatorFirstSellEvent":exact[0]["key"] if exact else None,
        "creatorObservedSellUsd":sum(r["usd"] for r in exact if r["usd"] is not None) if creator else None,
        "creatorUnpricedSells":sum(r["usd"] is None for r in exact) if creator else None,
        "creatorSellsFirstMinuteObserved":len(early) if creator and launch is not None else None,
        "largestWalletShareOfObservedPricedSells5m":max(priced.values())/total if total>0 else None,
        "unpricedSells5m":sum(r["usd"] is None for r in sells),
        "linkedWalletAttributionVerified":False}

def launch_episode(rows,launch,at,horizon,dd):
    if launch is None:
        return None
    # Event-time observations only; even a launch within the lookback does not
    # establish uninterrupted provider coverage.
    age=at-launch
    if not 0<=age<=horizon:
        return None
    early=[r for r in rows if launch<=r["chain_at"]<=launch+60000]
    first=peak_drawdown(early)
    return {"launchAtMs":launch,"ageMs":age,"firstMinuteTradesObserved":len(early),
        "firstMinuteWindowElapsed":age>=60000,"firstMinuteCollapse":first,
        "firstMinuteSevereCollapseObserved":bool(first and first["drop"]>=DRAWDOWN),
        "worstCollapseAfterLaunchObserved":bool(dd and dd["peakAtMs"]>=launch and dd["drop"]>=DRAWDOWN),
        "coverageComplete":False}

def rank_map(values):
    # Tie-aware empirical midrank among recently trading tokens only.
    counts=collections.Counter(values);n=len(values);seen=0;out={}
    for v,k in sorted(counts.items()):
        out[v]=(seen+k/2)/n
        seen+=k
    return out

def read_population(db,at,horizon):
    db.execute("BEGIN")
    try:
        cursor,checkpoint_hash=db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
        baseline,baseline_hash=db.execute("SELECT baseline_cursor,baseline_hash FROM risk_evidence_meta WHERE id=1").fetchone()
        rowid=db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]
        registry=db.execute("""SELECT r.mint,r.registered_at_ms,t.identity_source,t.launch_at,t.supply,t.complete_slot,t.quote,t.creator
            FROM lifecycle_registry r LEFT JOIN token t ON t.mint=r.mint ORDER BY r.mint""").fetchall()
        result=[];budget=MAX_ROWS
        for t in registry:
            mint=t["mint"]
            last=db.execute("SELECT max(chain_at) FROM trade WHERE mint=? AND chain_at<=?",(mint,at)).fetchone()[0]
            rows=db.execute("""SELECT key,receipt_id,chain_at,slot,ordinal,pair,quote_symbol,price_kind,price_quote,quote_reserve,quote_raw,wallet,side,usd
                FROM trade WHERE mint=? AND chain_at>? AND chain_at<=? ORDER BY chain_at,slot,receipt_id,ordinal,key LIMIT ?""",(mint,at-horizon,at,budget+1)).fetchall()
            budget-=len(rows)
            if budget<0:
                raise ValueError("row budget exceeded; no partial population or decisions published")
            vaults=db.execute("""SELECT * FROM vault_history WHERE mint=? AND received>? AND received<=?
                ORDER BY received,slot,receipt_id LIMIT ?""",(mint,at-horizon,at,budget+1)).fetchall()
            budget-=len(vaults)
            if budget<0:
                raise ValueError("vault row budget exceeded")
            dd=peak_drawdown(rows);curve,dual=reserve_evidence(rows,vaults)
            flags=[]
            if dd and dd["drop"]>=DRAWDOWN:
                flags.append("OBSERVED_SEVERE_PRICE_COLLAPSE")
            if curve and curve["drop"]>=RESERVE_DECLINE:
                flags.append("OBSERVED_CURVE_QUOTE_RESERVE_DECLINE")
            if dual and dual["jointDrop"]>=DUAL_VAULT_DECLINE:
                flags.append("OBSERVED_DUAL_VAULT_DECLINE")
            # Same-pair collapse and dual-vault decline within five minutes
            # are corroborating review signals, not withdrawal attribution.
            corroborated=bool(dd and dual and dd["drop"]>=DRAWDOWN and dual["jointDrop"]>=DUAL_VAULT_DECLINE
                and dd["pair"]==dual["pair"] and abs(dd["troughAtMs"]-dual["afterAtMs"])<=WINDOW)
            risk="CORROBORATED_RISK_REVIEW" if corroborated else "OBSERVED_RISK_SIGNAL" if flags else "RISK_UNVERIFIED"
            milestones=milestone_research(rows,t["supply"],t["launch_at"]) if t["identity_source"]=="NATIVE_CREATE_EVENT" else []
            result.append({"mint":mint,"registeredAtMs":t["registered_at_ms"],"launchAtMs":t["launch_at"],"identitySource":t["identity_source"],
                "lastTradeAtMs":last,"silenceMs":None if last is None else at-last,"features":features(rows,at),
                "risk":risk,"riskFlags":flags,"creatorEvidence":creator_evidence(rows,t["creator"],t["launch_at"],at),"launchEpisode":launch_episode(rows,t["launch_at"],at,horizon,dd),"priceCollapse":dd,"curveReserve":curve,"dualVault":dual,"vaultObservations":len(vaults),
                "milestones":milestones,"rugConfirmed":False,"coverageComplete":False})
        return {"projectionCursor":cursor,"checkpointHash":checkpoint_hash,"canonicalRowid":rowid,
                "baselineCursor":baseline,"baselineHash":baseline_hash,"asOfMs":at,"horizonMs":horizon,"rowsRead":MAX_ROWS-budget,"tokens":result}
    finally:
        db.rollback()

def proposed(t,ranks,h,at,protected):
    f=t["features"];active=f["trades5m"]>0
    # Missing pricing is explicit, not an imputed zero-volume rank.
    components={k:ranks[k].get(f[k]) for k in ranks} if active else {}
    scores=[v for v in components.values() if v is not None]
    score=sum(scores)/len(scores) if scores else None
    good=healthy_span(h,at,2*WINDOW)
    known=t["identitySource"] in ("NATIVE_CREATE_EVENT","VERIFIED_ACCOUNT_READ")
    fresh_launch=t["launchAtMs"] is not None and 0<=at-t["launchAtMs"]<=WINDOW
    if t["mint"] in protected:
        tier="P0";reason="PROTECTED_WATCH"
    elif t["risk"]=="CORROBORATED_RISK_REVIEW":
        tier="P2";reason="QUARANTINE_REVIEW_NOT_RETIREMENT"
    elif not good or not known or t["lastTradeAtMs"] is None or f["unpriced5m"]:
        tier="P2";reason="UNCERTAIN_OBSERVATION"
    elif t["riskFlags"]:
        tier="P2";reason="RISK_REVIEW"
    elif fresh_launch:
        tier="P2";reason="RECENT_LAUNCH"
    elif active and score is not None and score>=.75 and f["wallets5m"]>=2:
        tier="P1";reason="RELATIVE_ACTIVITY"
    elif active:
        tier="P2";reason="OBSERVED_ACTIVITY"
    elif t["silenceMs"]>=3600000 and healthy_span(h,at,3600000):
        tier="P4";reason="OBSERVED_SILENCE_1H"
    elif t["silenceMs"]>=WINDOW:
        tier="P3";reason="OBSERVED_SILENCE_5M"
    else:
        tier="P2";reason="OBSERVATION"
    return tier,reason,score,components

def decide(t,ranks,h,at,protected,old):
    tier,reason,score,components=proposed(t,ranks,h,at,protected)
    prior=old or {}
    previous=prior.get("priority","P2")
    streak=prior.get("streak",0)+1 if prior.get("proposal")==tier else 1
    # Risk-review history is sticky, never silently cleared by lookback expiry.
    hold=bool(prior.get("reviewHold") or t["risk"]=="CORROBORATED_RISK_REVIEW")
    if hold and tier!="P0":
        tier="P2";reason="PERSISTENT_RISK_REVIEW";streak=1
    # Demotions require three repeated, closely spaced proposals. Promotion
    # is immediate on new observed activity, uncertainty or protection.
    if not old or not 0<at-prior.get("asOfMs",0)<=90000 or not healthy_span(h,at,2*WINDOW) or h["uptimeSeconds"]<prior.get("uptimeSeconds",0) or h["gaps"]!=prior.get("coverageGaps"):
        streak=1
    effective=tier
    if int(tier[1])>int(previous[1]) and streak<3 and not hold and reason not in ("UNCERTAIN_OBSERVATION","RISK_REVIEW"):
        effective=previous
    reactivated=bool(previous in ("P3","P4") and t["features"]["trades5m"]>0 and effective in ("P0","P1","P2") and t["lastTradeAtMs"] is not None and (prior.get("lastTradeAtMs") is None or t["lastTradeAtMs"]>prior["lastTradeAtMs"]))
    lifecycle="QUARANTINE_REVIEW" if hold else "ACTIVE" if effective in ("P0","P1") else "OBSERVATION" if effective=="P2" else "COOLING" if effective=="P3" else "DORMANT_CANDIDATE"
    return {"mint":t["mint"],"asOfMs":at,"lastTradeAtMs":t["lastTradeAtMs"],"proposal":tier,"priority":effective,"reason":reason,"streak":streak,"activityScore":score,
            "components":components,"reviewHold":hold,"uptimeSeconds":h["uptimeSeconds"],"coverageGaps":h["gaps"],"proposedLifecycle":lifecycle,"reactivationObserved":reactivated,
            "retirementAuthorized":False,"resourceChangeApplied":False,"suggestedRefreshMs":{"P0":1000,"P1":1000,"P2":5000,"P3":30000,"P4":60000}[effective]}

SCHEMA="""
CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY CHECK(id=1),source TEXT NOT NULL,baseline_cursor INTEGER NOT NULL,baseline_hash TEXT,rules TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scans(id INTEGER PRIMARY KEY,as_of INTEGER NOT NULL UNIQUE,cursor INTEGER NOT NULL,report TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS current(mint TEXT PRIMARY KEY,decision TEXT NOT NULL,evidence TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS transitions(id INTEGER PRIMARY KEY,scan INTEGER NOT NULL,mint TEXT NOT NULL,previous TEXT,decision TEXT NOT NULL,evidence TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS transitions_mint ON transitions(mint,id);
CREATE TABLE IF NOT EXISTS milestone_observations(mint TEXT NOT NULL,pair TEXT NOT NULL,quote TEXT NOT NULL,kind TEXT NOT NULL,threshold INTEGER NOT NULL,anchor_event TEXT NOT NULL,first_scan INTEGER NOT NULL,last_scan INTEGER NOT NULL,evidence TEXT NOT NULL,PRIMARY KEY(mint,pair,quote,kind,threshold,anchor_event));
"""
def persist(db,pop,h,protected,source_path):
    at=pop["asOfMs"];tokens=pop["tokens"]
    active=[t["features"] for t in tokens if t["features"]["trades5m"]]
    keys=("trades5m","wallets5m","fullyPricedVolume5m","activeSeconds5m","tradeRateDelta5m","returningWallets5m")
    ranks={k:rank_map([f[k] for f in active if f[k] is not None]) for k in keys}
    db.execute("BEGIN IMMEDIATE")
    try:
        identity=(str(source_path.resolve()),pop["baselineCursor"],pop["baselineHash"],RULES)
        saved=db.execute("SELECT source,baseline_cursor,baseline_hash,rules FROM meta WHERE id=1").fetchone()
        if saved is None:
            db.execute("INSERT INTO meta VALUES(1,?,?,?,?)",identity)
        elif tuple(saved)!=identity:
            raise ValueError("shadow source/rules changed; use a new output directory")
        prior_scan=db.execute("SELECT as_of,cursor FROM scans ORDER BY id DESC LIMIT 1").fetchone()
        if prior_scan and (at<=prior_scan[0] or pop["projectionCursor"]<prior_scan[1]):
            raise ValueError("nonmonotonic scan")
        scan=db.execute("INSERT INTO scans(as_of,cursor,report) VALUES(?,?,?)",(at,pop["projectionCursor"],"{}")).lastrowid
        counts=collections.Counter();risks=collections.Counter();milestones=collections.Counter();launches=collections.Counter();changes=0;reactivations=0
        latest=[]
        for t in tokens:
            old=db.execute("SELECT decision,evidence FROM current WHERE mint=?",(t["mint"],)).fetchone()
            old_d=json.loads(old[0]) if old else None
            old_e=json.loads(old[1]) if old else None
            d=decide(t,ranks,h,at,protected,old_d)
            ev={**t,"milestones":[]}
            # Preserve actual evidence on a new transition rather than only score.
            key=lambda d,e:(d["priority"],d["proposedLifecycle"],d["reviewHold"],d["reason"],tuple(e["riskFlags"]))
            if not old or key(d,ev)!=key(old_d,old_e):
                db.execute("INSERT INTO transitions(scan,mint,previous,decision,evidence) VALUES(?,?,?,?,?)",
                    (scan,t["mint"],old[0] if old else None,json.dumps(d,allow_nan=False),json.dumps(ev,allow_nan=False)))
                changes+=1
            db.execute("INSERT INTO current VALUES(?,?,?) ON CONFLICT(mint) DO UPDATE SET decision=excluded.decision,evidence=excluded.evidence",
                (t["mint"],json.dumps(d,allow_nan=False),json.dumps(ev,allow_nan=False)))
            counts[d["priority"]]+=1;risks[t["risk"]]+=1;reactivations+=d["reactivationObserved"]
            episode=t["launchEpisode"]
            if episode is not None:
                launches["launchesInLookback"]+=1
                launches["firstMinuteElapsed"]+=episode["firstMinuteWindowElapsed"]
                launches["firstMinuteCollapseObserved"]+=episode["firstMinuteSevereCollapseObserved"]
                launches["collapseAfterLaunchObserved"]+=episode["worstCollapseAfterLaunchObserved"]
                launches["creatorSellsFirstMinuteObserved"]+=bool(t["creatorEvidence"]["creatorSellsFirstMinuteObserved"])
            for m in t["milestones"]:
                db.execute("""INSERT INTO milestone_observations VALUES(?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(mint,pair,quote,kind,threshold,anchor_event) DO UPDATE SET last_scan=excluded.last_scan,evidence=excluded.evidence""",
                    (t["mint"],m["pair"],m["quote"],m["priceKind"],m["thresholdUsd"],m["anchorEvent"],scan,scan,json.dumps(m,allow_nan=False)))
                for horizon,o in m["outcomes"].items():
                    milestones[(m["thresholdUsd"],horizon,"LEFT_CENSORED" if m["leftCensored"] else o["outcome"])]+=1
            latest.append({"decision":d,"evidence":ev})
        report={k:v for k,v in pop.items() if k!="tokens"}
        report.update(phase=PHASE,rules=RULES,scanId=scan,health=h,registryTokens=len(tokens),activeTokens=len(active),
            priorityCounts=dict(counts),riskCounts=dict(risks),transitions=changes,reactivations=reactivations,
            protectedRequested=len(protected),protectedRegistered=counts["P0"],launchEpisodeCounts=dict(launches),
            milestoneSeriesOutcomes=[{"thresholdUsd":k[0],"horizonMs":int(k[1]),"outcome":k[2],"seriesCount":v} for k,v in sorted(milestones.items())],
            coverageComplete=False,executionReady=False,enforcementEnabled=False,retirementEnabled=False,
            limitations=["Retrospective canonical observations, not causal or complete provider coverage.",
                "Risk flags are heuristic review signals, never confirmed rug attribution.",
                "Milestones are launch-supply FDV observations per comparable series; censored and left-censored samples are not survival estimates.",
                "Proposed priorities and cadences do not alter the live collector or recovery scheduler."])
        db.execute("UPDATE scans SET report=? WHERE id=?",(json.dumps(report,allow_nan=False),scan))
        db.commit()
        return report,latest
    except BaseException:
        db.rollback()
        raise

def atomic(path,data):
    temp=path.with_suffix(path.suffix+".tmp")
    with temp.open("w",encoding="utf-8") as out:
        out.write(data);out.flush();os.fsync(out.fileno())
    os.replace(temp,path)

def dashboard(report,latest):
    esc=lambda x:html.escape(str(x))
    rows=sorted(latest,key=lambda x:(x["decision"]["priority"],not x["decision"]["reviewHold"],-(x["decision"]["activityScore"] or 0),x["decision"]["mint"]))
    body=[]
    for x in rows[:500]:
        d=x["decision"];e=x["evidence"];f=e["features"]
        body.append("<tr>"+"".join("<td>"+esc(v)+"</td>" for v in (d["mint"],d["priority"],d["proposedLifecycle"],e["risk"],
            ", ".join(e["riskFlags"]),f["trades5m"],f["wallets5m"],f'{f["pricedVolume5m"]:.2f}',d["reason"]))+"</tr>")
    return """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Meme Radar — Shadow lifecycle</title>
<style>body{background:#080808;color:#eee;font:14px system-ui;margin:24px}h1{font-size:24px}small,p{color:#aaa}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #333;text-align:left;overflow-wrap:anywhere}th{position:sticky;top:0;background:#171717}td:first-child{max-width:240px;font-family:monospace;font-size:11px}.cards{display:flex;gap:16px;flex-wrap:wrap}.card{border:1px solid #333;padding:14px;border-radius:8px}</style>
<h1>Lifecycle intelligence · SHADOW ONLY</h1><p>Observed canonical evidence; no confirmed rug attribution or trading. Refresh file for latest scan.</p>
<div class="cards">"""+ "".join('<div class="card">'+esc(k)+'<h2>'+esc(v)+'</h2></div>' for k,v in report["priorityCounts"].items())+"""</div><p>Registry: """+esc(report["registryTokens"])+""" · Active: """+esc(report["activeTokens"])+""" · Cursor: """+esc(report["projectionCursor"])+""" · First 500 ranked rows (all decisions in SQLite)</p>
<table><thead><tr><th>Mint</th><th>Priority</th><th>Proposed lifecycle</th><th>Risk</th><th>Evidence flags</th><th>5m trades</th><th>Wallets</th><th>Priced USD</th><th>Reason</th></tr></thead><tbody>"""+ "".join(body)+"</tbody></table></html>"

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True)
    p.add_argument("--protected",type=Path,help="JSON array of protected mint strings")
    p.add_argument("--interval",type=int,default=30)
    p.add_argument("--samples",type=int,default=1)
    p.add_argument("--lookback-minutes",type=int,default=60)
    a=p.parse_args()
    if not 10<=a.interval<=60 or not 1<=a.samples<=10000 or not 60<=a.lookback_minutes<=1440:
        p.error("invalid sampling settings")
    if a.output_dir.resolve().is_relative_to(a.directory.resolve()):
        p.error("shadow output must be separate from canonical storage")
    a.output_dir.mkdir(parents=True,exist_ok=True)
    protected=set()
    if a.protected:
        values=json.loads(a.protected.read_text())
        if not isinstance(values,list) or any(not isinstance(m,str) or not 32<=len(m)<=44 or any(c not in "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz" for c in m) for m in values):
            p.error("protected file must be a JSON array of base58 mint strings")
        protected=set(values)
    path=a.output_dir/"shadow.sqlite"
    if path.is_symlink():
        p.error("unsafe shadow database")
    with (a.output_dir/"shadow.lock").open("a") as lock,contextlib.closing(sqlite3.connect(path,timeout=5)) as out,contextlib.closing(source(a.directory)) as db:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        out.execute("PRAGMA journal_mode=WAL")
        out.execute("PRAGMA synchronous=FULL")
        out.executescript(SCHEMA)
        for i in range(a.samples):
            start=time.monotonic()
            h=health();pop=read_population(db,now(),a.lookback_minutes*60000)
            report,latest=persist(out,pop,h,protected,a.directory)
            report["elapsedSeconds"]=time.monotonic()-start
            # Linux peak RSS of this worker, not Rust engine memory.
            import resource
            report["workerPeakRssBytes"]=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*1024
            atomic(a.output_dir/"latest.json",json.dumps(report,indent=2,allow_nan=False))
            atomic(a.output_dir/"dashboard.html",dashboard(report,latest))
            # A fresh, expiring preference document for optional metadata-only
            # scheduling. Never a token blocklist or execution authorization.
            cooled={x["decision"]["mint"]:x["evidence"]["lastTradeAtMs"] for x in latest
                if x["decision"]["priority"] in ("P3","P4") and not x["decision"]["reviewHold"]
                and not x["evidence"]["riskFlags"] and not x["evidence"]["features"]["trades5m"]
                and x["evidence"]["lastTradeAtMs"] is not None}
            report["metadataPreferenceCandidates"]=len(cooled)
            atomic(a.output_dir/"latest.json",json.dumps(report,indent=2,allow_nan=False))
            atomic(a.output_dir/"metadata-preference.json",json.dumps({"revision":"RUST.6R-METADATA-1",
                "sourceDirectory":str(a.directory.resolve()),"asOfMs":pop["asOfMs"],"sourceCursor":pop["projectionCursor"],
                "coverageGaps":h["gaps"],"eligible":healthy_span(h,pop["asOfMs"],2*WINDOW),
                "cooled":cooled},allow_nan=False))
            print(json.dumps(report,allow_nan=False),flush=True)
            if i+1<a.samples:
                time.sleep(max(1,a.interval-(time.monotonic()-start)))
    return 0
if __name__=="__main__":
    raise SystemExit(main())
