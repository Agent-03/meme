#!/usr/bin/env python3
"""RUST.6R: receipt-linked creator, liquidity and pre-collapse research.
No trading or confirmed fraud labels. Read-only canonical/archive locator.
"""
import argparse
import collections
import contextlib
import json
import os
from pathlib import Path
import sqlite3
import time

SCHEMA="6R-v1"
LANDMARKS=(5000,15000,30000,60000)
FOLLOW=300000
MAX_ROWS=1_000_000
MAX_LAUNCHES=20000
PROGRAM_BLOB="d907b16a91f035aeb3c3182bfa0972a91bf23a86"

def ro(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("unsafe or missing "+str(path))
    return path.resolve().as_uri()+"?mode=ro"

def atomic(path,data):
    tmp=path.with_suffix(path.suffix+".tmp")
    with tmp.open("x") as out:
        json.dump(data,out,indent=2,allow_nan=False);out.flush();os.fsync(out.fileno())
    os.replace(tmp,path)

def comparable(r):
    return (r["pair"],r["quote_symbol"],r["price_kind"])

def withdrawal_research(db,path,cursor):
    if path is None:
        return {"provided":False,"events":[],"coverageComplete":False}
    seen={};events=[];unmapped=[];duplicates=0;summary=None;lines=0
    with path.open() as f:
        for line in f:
            if len(line)>65536 or lines>=MAX_ROWS:
                raise ValueError("liquidity input budget")
            lines+=1;v=json.loads(line)
            if summary is not None:
                raise ValueError("data after summary")
            if v["type"]=="SUMMARY":
                summary=v;continue
            if v["type"]!="LIQUIDITY_EVENT" or v["receiptId"]>cursor:
                raise ValueError("unexpected or not projected liquidity evidence")
            e=v["event"];payload=bytes.fromhex(e["payloadHex"])
            if len(payload) not in (256,264) or e["schemaBlob"]!=PROGRAM_BLOB:
                raise ValueError("unexpected native layout")
            if len(payload)==264:
                if e.get("layout")!="OBSERVED_OPAQUE_TAIL_8" or e.get("opaqueTailHex")!=payload[256:].hex() or e.get("extendedLayoutVerified") is not False:
                    raise ValueError("opaque liquidity extension mismatch")
            elif e.get("layout","PINNED_EXACT")!="PINNED_EXACT" or e.get("opaqueTailHex") is not None:
                raise ValueError("exact liquidity layout mismatch")
            # Independently verify integer fields, discriminator and pubkeys.
            disc={"WITHDRAW":"1609851aa02c47c0","DEPOSIT":"78f83d531f8e6b90"}[e["kind"]]
            if payload[:8].hex()!=disc:
                raise ValueError("wrong event discriminator")
            def key(b):
                alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
                n=int.from_bytes(b,"big");s=""
                while n:n,d=divmod(n,58);s=alphabet[d]+s
                return "1"*(len(b)-len(b.lstrip(b"\0")))+s
            for name,i in (("lpRaw",1),("poolBaseRaw",6),("poolQuoteRaw",7),("baseRaw",8),("quoteRaw",9),("lpSupplyRaw",10)):
                if int(e[name])!=int.from_bytes(payload[8+8*i:16+8*i],"little"):
                    raise ValueError("native amount mismatch")
            for name,i in (("pool",0),("user",1),("userBaseAccount",2),("userQuoteAccount",3),("userLpAccount",4)):
                if e[name]!=key(payload[96+32*i:128+32*i]):
                    raise ValueError("native key mismatch")
            if e["timestamp"]!=int.from_bytes(payload[8:16],"little",signed=True):
                raise ValueError("native timestamp mismatch")
            r=db.execute("SELECT sha256 FROM live.location WHERE id=?",(v["receiptId"],)).fetchone()
            if r is None or r[0]!=v["receiptHash"]:
                raise ValueError("receipt hash mismatch")
            # Repeated receipt deliveries dedup by signature/payload/ordinal.
            # Distinct layouts/ordering across sources are outside replay scope.
            k=(v["signature"],e["payloadHex"],v["ordinal"])
            if k in seen:
                if seen[k]!=v["slot"]:raise ValueError("signature slot conflict")
                duplicates+=1;continue
            seen[k]=v["slot"]
            p=db.execute("SELECT p.mint,p.quote,t.creator FROM pool p LEFT JOIN token t ON t.mint=p.mint WHERE p.address=?",(e["pool"],)).fetchone()
            witness={"receiptId":v["receiptId"],"receiptHash":v["receiptHash"],"signature":v["signature"],"ordinal":v["ordinal"],"slot":v["slot"],
                "receivedAtMs":v["receivedAtMs"],"event":e,"actorAttribution":"NATIVE_EVENT_USER","fraudConfirmed":False}
            if p is None:
                unmapped.append({**witness,"mint":None,"quoteMint":None,"mappingStatus":"UNMAPPED_AT_SNAPSHOT"})
                continue
            events.append({**witness,"mint":p["mint"],"quoteMint":p["quote"],
                "exactCurrentCreatorMatch":None if p["creator"] is None else p["creator"]==e["user"]})
    if summary is None or summary["through"]>cursor or summary["liquidityEvents"]!=lines-1 or summary["scope"]!="PINNED_PROGRAM_LOGS_ONLY" or summary["through"]-summary["after"]!=sum(summary[k] for k in ("fullSuccessfulLogReceipts","excludedLogReceipts","otherReceiptKinds")):
        raise ValueError("incomplete replay summary")
    if any(not summary["after"]<x["receiptId"]<=summary["through"] for x in events+unmapped):
        raise ValueError("replay witness outside range")
    pool_diagnostics={}
    targets={x["event"]["pool"] for x in unmapped}
    if len(targets)>5000:
        raise ValueError("unmapped pool diagnostic budget exceeded")
    if targets:
        # Read existing recovery classifications and native creation event
        # candidates in ONE pass; do not promote these pools into canonical scope.
        for pool in sorted(targets):
            reason=db.execute("SELECT last_reason FROM recovery WHERE kind='pool' AND key=?",(pool,)).fetchone()
            pool_diagnostics[pool]={"pool":pool,"recoveryReasonAtSnapshot":reason[0] if reason else None,
                "nativeCreationCandidates":[],"creationCandidatesTruncated":False}
        for r in db.execute("""SELECT key,receipt_id,slot,state,body FROM event
            WHERE program='pumpswap' AND name='CreatePoolEvent' AND receipt_id<=?""",(cursor,)):
            fields=json.loads(r["body"])["fields"];pool=fields.get("pool")
            if pool not in targets:continue
            entry=pool_diagnostics[pool]
            if len(entry["nativeCreationCandidates"])>=20:
                entry["creationCandidatesTruncated"]=True;continue
            entry["nativeCreationCandidates"].append({"eventKey":r["key"],"receiptId":r["receipt_id"],"slot":r["slot"],"eventState":r["state"],
                "baseMintCandidate":fields.get("base_mint"),"quoteMintCandidate":fields.get("quote_mint"),"poolCreatorCandidate":fields.get("creator"),
                "poolIndex":fields.get("index"),"baseDecimals":fields.get("base_mint_decimals"),"quoteDecimals":fields.get("quote_mint_decimals")})
        for entry in pool_diagnostics.values():
            entry["classification"]="OUTSIDE_CANONICAL_SCOPE_RECOVERY_REASON" if entry["recoveryReasonAtSnapshot"]=="POOL_OUTSIDE_CANONICAL_SCOPE" else "NATIVE_CREATION_CANDIDATE" if entry["nativeCreationCandidates"] else "UNRESOLVED_POOL"
    return {"provided":True,"summary":summary,"events":events,"unmappedWitnesses":unmapped,"unmappedEvents":len(unmapped),"duplicateEvents":duplicates,
            "unmappedPoolDiagnostics":list(pool_diagnostics.values()),"unmappedPoolCount":len(targets),
            "allDecodedWithdrawals":sum(x["event"]["kind"]=="WITHDRAW" for x in events+unmapped),
            "allDecodedDeposits":sum(x["event"]["kind"]=="DEPOSIT" for x in events+unmapped),
            "mappedOpaqueTailEvents":sum(x["event"].get("layout")=="OBSERVED_OPAQUE_TAIL_8" for x in events),
            "withdrawals":sum(x["event"]["kind"]=="WITHDRAW" for x in events),
            "deposits":sum(x["event"]["kind"]=="DEPOSIT" for x in events),
            "coverageComplete":False,"rawInvocationReverifiedByPython":False}

def drawdown(rows):
    peaks={};worst=None
    for r in rows:
        k=comparable(r);p=peaks.get(k)
        if p is None or r["price_quote"]>p["price_quote"]:
            peaks[k]=r;continue
        if r["chain_at"]<=p["chain_at"]:continue
        d=1-r["price_quote"]/p["price_quote"]
        if worst is None or d>worst["drop"]:
            worst={"drop":d,"peakEvent":p["key"],"troughEvent":r["key"],"peakReceipt":p["receipt_id"],"troughReceipt":r["receipt_id"],
                   "peakAtMs":p["chain_at"],"troughAtMs":r["chain_at"],"peak":p["price_quote"],"trough":r["price_quote"],"series":list(k)}
    return worst

def capital(rows,creator):
    sells=[r for r in rows if r["side"]=="sell"]
    by_wallet=collections.defaultdict(float);raw=collections.defaultdict(lambda:[0,0])
    own=[];buys=[];unknown=0
    for r in rows:
        if r["side"]=="sell":
            if r["usd"] is None:unknown+=1
            else:by_wallet[r["wallet"]]+=r["usd"]
        if creator and r["wallet"]==creator:
            raw[r["quote_symbol"]][r["side"]=="sell"]+=int(r["quote_raw"])
            (own if r["side"]=="sell" else buys).append(r)
    total=sum(by_wallet.values())
    # Co-occurrence is not proof that wallets are linked or coordinated.
    buckets=collections.defaultdict(set)
    for r in sells:buckets[r["chain_at"]//1000].add(r["wallet"])
    return {"trades":len(rows),"wallets":len({r["wallet"] for r in rows}),"sellWallets":len({r["wallet"] for r in sells}),
        "creatorSells":len(own) if creator else None,"creatorBuys":len(buys) if creator else None,
        "creatorSellUsdObserved":sum(r["usd"] for r in own if r["usd"] is not None) if creator else None,
        "creatorUnpricedSells":sum(r["usd"] is None for r in own) if creator else None,
        "creatorFirstSellEvent":own[0]["key"] if own else None,
        "creatorRawByQuote":{k:{"buyRaw":str(v[0]),"sellRaw":str(v[1]),"netSellRaw":str(v[1]-v[0])} for k,v in raw.items()},
        "pricedSellUsd":total,"unpricedSells":unknown,
        "largestWalletPricedSellShare":max(by_wallet.values())/total if total>0 else None,
        "sellWalletHhi":sum((v/total)**2 for v in by_wallet.values()) if total>0 else None,
        "maxDistinctSameSecondSellers":max(map(len,buckets.values()),default=0),
        "walletLinksVerified":False}

def landmarks(rows,launch,creator,at):
    result=[]
    for span in LANDMARKS:
        # Decision clock begins when native launch was received, not when
        # its chain timestamp happened. Exclude late-received features.
        cutoff=launch["received"]+span
        if cutoff>at:continue
        past=[r for r in rows if launch["chain_at"]<=r["chain_at"]<=cutoff and r["received"]<=cutoff]
        # Only series with a pre-cutoff mark can have a forward target.
        anchors={comparable(r):r for r in past}
        outcomes=[]
        for k,p in anchors.items():
            future=[r for r in rows if comparable(r)==k and cutoff<r["chain_at"]<=cutoff+FOLLOW]
            later=any(comparable(r)==k and r["chain_at"]>=cutoff+FOLLOW for r in rows)
            worst=min(future,key=lambda r:r["price_quote"],default=None)
            severe=bool(worst and worst["price_quote"]<=.2*p["price_quote"])
            outcomes.append({"series":list(k),"anchorEvent":p["key"],"anchorReceipt":p["receipt_id"],"anchorMark":p["price_quote"],
                "troughEvent":worst["key"] if worst else None,"troughMark":worst["price_quote"] if worst else None,
                "outcome":"COLLAPSE_OBSERVED" if severe else "NO_COLLAPSE_OBSERVED_WITH_FOLLOWUP" if later else "CENSORED"})
        result.append({"landmarkMs":span,"cutoffMs":cutoff,"features":capital(past,creator),
            "preexistingSevereCollapse":bool((d:=drawdown(past)) and d["drop"]>=.8),
            "seriesOutcomes":outcomes,"projectionAvailabilityVerified":False})
    return result

def recovery(rows,dd,at):
    if dd is None or dd["drop"]<.8:return None
    after=[r for r in rows if list(comparable(r))==dd["series"] and dd["troughAtMs"]<r["chain_at"]<=dd["troughAtMs"]+900000]
    best=max(after,key=lambda r:r["price_quote"],default=None)
    follow=any(list(comparable(r))==dd["series"] and r["chain_at"]>=dd["troughAtMs"]+900000 for r in rows)
    return {"bestEvent":best["key"] if best else None,"bestMark":best["price_quote"] if best else None,
        "recoveredHalfPeakObserved":bool(best and best["price_quote"]>=.5*dd["peak"]),
        "doubledTroughObserved":bool(best and best["price_quote"]>=2*dd["trough"]),
        "followupAtOrBeyond15m":follow,"windowElapsed":at>=dd["troughAtMs"]+900000,"coverageComplete":False}

def study(db,at,hours,liquidity_path):
    cursor,hash_=db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
    rowid=db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]
    # Accepted native create events, not the mutable current creator field.
    launches={};conflicts=set()
    for r in db.execute("""SELECT key,receipt_id,chain_at,received,json_extract(body,'$.fields.mint') AS mint,
       json_extract(body,'$.fields.creator') AS creator FROM event WHERE state='IDENTITY' AND program='pumpfun' AND name='CreateEvent' AND receipt_id<=? ORDER BY receipt_id,key""",(cursor,)):
        if not r["mint"] or not r["creator"] or r["received"]>at:continue
        m=r["mint"]
        if m in launches and launches[m]["creator"]!=r["creator"]:conflicts.add(m)
        launches.setdefault(m,dict(r))
        if len(launches)>MAX_LAUNCHES:raise ValueError("launch history budget exceeded; no partial study")
    by_creator=collections.defaultdict(list)
    for m,l in launches.items():
        if m not in conflicts:by_creator[l["creator"]].append(l)
    selected=[l for m,l in launches.items() if m not in conflicts and at-hours*3600000<=l["received"]<=at]
    selected.sort(key=lambda l:(l["received"],l["receipt_id"],l["key"]))
    liquidity=withdrawal_research(db,liquidity_path,cursor)
    withdrawals=collections.defaultdict(list)
    for v in liquidity["events"]:
        if v["event"]["kind"]=="WITHDRAW":withdrawals[v["mint"]].append(v)
    budget=MAX_ROWS;episodes=[];counts=collections.Counter();risk_counts=collections.Counter();cohorts=collections.Counter()
    for l in selected:
        rows=[dict(r) for r in db.execute("""SELECT key,receipt_id,chain_at,received,pair,quote_symbol,price_kind,price_quote,quote_raw,wallet,side,usd
          FROM trade WHERE mint=? AND chain_at>=? AND chain_at<=? AND received<=? AND rowid<=?
          ORDER BY chain_at,slot,receipt_id,ordinal,key LIMIT ?""",(l["mint"],l["chain_at"],at,at,rowid,budget+1))]
        budget-=len(rows)
        if budget<0:raise ValueError("trade row budget exceeded; no partial study")
        prior=[x for x in by_creator[l["creator"]] if x["receipt_id"]<l["receipt_id"] and x["received"]<l["received"]]
        dd=drawdown(rows)
        creator_sells=[r for r in rows if dd and dd["drop"]>=.8 and r["wallet"]==l["creator"] and r["side"]=="sell" and dd["peakAtMs"]<=r["chain_at"]<dd["troughAtMs"] and list(comparable(r))==dd["series"]]
        linked=[v for v in withdrawals[l["mint"]] if dd and dd["drop"]>=.8 and v["event"]["pool"]==dd["series"][0] and dd["peakAtMs"]<=v["event"]["timestamp"]*1000<=dd["troughAtMs"]]
        risk="WITHDRAWAL_AND_COLLAPSE_REVIEW" if linked else "CREATOR_SELL_AND_COLLAPSE_REVIEW" if creator_sells else "SEVERE_COLLAPSE_REVIEW" if dd and dd["drop"]>=.8 else "RISK_UNVERIFIED"
        risk_counts[risk]+=1
        ep={"launch":l,"priorObservedCreatorLaunches":len(prior),"priorLaunchWitnesses":[{"mint":x["mint"],"event":x["key"],"receiptId":x["receipt_id"]} for x in prior[-20:]],
            "priorLaunchWitnessesTruncated":len(prior)>20,"riskReview":{"classification":risk,"creatorSellEventsBeforeTrough":[r["key"] for r in creator_sells],
                "withdrawalWitnesses":[{"receiptId":v["receiptId"],"ordinal":v["ordinal"],"exactLaunchCreatorMatch":v["event"]["user"]==l["creator"]} for v in linked],
                "fraudConfirmed":False,"retirementAuthorized":False},
            "capital":capital(rows,l["creator"]),"drawdown":dd,"recovery":recovery(rows,dd,at),"landmarks":landmarks(rows,l,l["creator"],at)}
        episodes.append(ep)
        for sample in ep["landmarks"]:
            for o in sample["seriesOutcomes"]:
                counts[(sample["landmarkMs"],o["outcome"],sample["preexistingSevereCollapse"])]+=1
                if not sample["preexistingSevereCollapse"]:
                    cohorts[(sample["landmarkMs"],"CREATOR_SELL_OBSERVED" if sample["features"]["creatorSells"] else "NO_CREATOR_SELL_OBSERVED",o["outcome"])]+=1
    return {"phase":"RUST.6R","rules":SCHEMA,"asOfMs":at,"projectionCursor":cursor,"checkpointHash":hash_,"canonicalRowid":rowid,
        "studyHours":hours,"creatorCount":len(by_creator),"nativeLaunchHistory":len(launches),"conflictingCreatorMints":len(conflicts),"episodes":episodes,
        "rowsRead":MAX_ROWS-budget,"liquidity":liquidity,
        "landmarkCounts":[{"landmarkMs":k[0],"outcome":k[1],"alreadyCollapsed":k[2],"seriesCount":n} for k,n in sorted(counts.items())],
        "riskReviewCounts":dict(risk_counts),"creatorSellLandmarkCohorts":[{"landmarkMs":k[0],"cohort":k[1],"outcome":k[2],"seriesCount":n} for k,n in sorted(cohorts.items())],
        "coverageComplete":False,"fraudLabelsValidated":False,"executionReady":False,"retirementAuthorized":False,
        "limitations":["Received-time features do not establish when canonical projection was available.",
            "Retrospective event-time outcomes; no observed collapse is not proof of survival.",
            "Creator matching is exact native launch identity; same-second sellers are not linked-wallet attribution.",
            "Liquidity replay excludes non-log sources and requires mapped canonical pools; witness hash and payload fields checked, invocation scope verified in Rust replay only.",
            "264-byte liquidity events use an assumed pinned prefix with an uninterpreted eight-byte extension; economic attribution requires additional native confirmation.",
            "No causal forward validation, no confirmed scam labels."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--hours",type=int,default=1)
    p.add_argument("--offline-latest",action="store_true",help="anchor research to latest canonical received market trade, not wall clock")
    p.add_argument("--liquidity-jsonl",type=Path);p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if not 1<=a.hours<=24 or a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):
        p.error("invalid hours or output path")
    started=time.monotonic()
    with contextlib.closing(sqlite3.connect(ro(a.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.row_factory=sqlite3.Row
        db.execute("ATTACH DATABASE ? AS live",(ro(a.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:
            raise ValueError("canonical schema v6 required")
        db.execute("BEGIN")
        latest=db.execute("SELECT max(received) FROM trade").fetchone()[0]
        if latest is None:raise ValueError("no canonical market trade")
        wall=time.time_ns()//1000000
        at=min(wall,latest) if a.offline_latest else wall
        if a.liquidity_jsonl is not None and not a.liquidity_jsonl.is_file():
            p.error("--liquidity-jsonl must name an existing replay file")
        report=study(db,at,a.hours,a.liquidity_jsonl)
        report.update(researchClock="LATEST_CANONICAL_TRADE_RECEIPT" if a.offline_latest else "WALL_CLOCK",
            latestCanonicalTradeReceivedMs=latest,wallClockMs=wall,canonicalTradeAgeMs=max(0,wall-latest))
        db.rollback()
    report["elapsedSeconds"]=time.monotonic()-started
    a.output.parent.mkdir(parents=True,exist_ok=True);atomic(a.output,report)
    print(json.dumps({k:v for k,v in report.items() if k not in ("episodes","liquidity")}|{"episodes":len(report["episodes"]),"liquidity":{k:v for k,v in report["liquidity"].items() if k not in ("events","unmappedWitnesses")}},indent=2))
if __name__=="__main__":main()
