#!/usr/bin/env python3
"""RUST.5S.3: real live hot-memory acceptance and canonical window parity."""
import argparse
import collections
import contextlib
import json
import math
from pathlib import Path
import sqlite3
import statistics
import time
import urllib.request

BASE="http://127.0.0.1:8788/api/mi/"
WINDOWS={"1s":1000,"5s":5000,"15s":15000,"30s":30000,"1m":60000,"5m":300000}
LATENCY_BOUNDS=[10,25,50,100,250,500,1000,2000,5000,10000,None]
def interval_latency(first,last,field):
    before=first[field];after=last[field]
    if len(before)!=len(LATENCY_BOUNDS) or len(after)!=len(LATENCY_BOUNDS):
        raise ValueError("wrong latency histogram")
    counts=[b-a for a,b in zip(before,after)]
    if any(n<0 for n in counts):
        raise ValueError("latency counter reset")
    total=sum(counts)
    def upper(p):
        if not total:
            return None
        target=math.ceil(total*p);seen=0
        for bound,n in zip(LATENCY_BOUNDS,counts):
            seen+=n
            if seen>=target:
                return bound
        return None
    return {"samples":total,"bucketUpperBoundsMs":LATENCY_BOUNDS,"counts":counts,
            "p95UpperMs":upper(.95),"p99UpperMs":upper(.99),"overflowSamples":counts[-1]}


ARCHIVE_STAGE_BOUNDS=[1,5,10,25,50,100,250,500,1000,5000,None]
def archive_stage_delta(before,after):
    counts=[b-a for a,b in zip(before["buckets"],after["buckets"])]
    samples=after["samples"]-before["samples"]
    if len(counts)!=len(ARCHIVE_STAGE_BOUNDS) or min(counts)<0 or sum(counts)!=samples:
        raise ValueError("archive stage counter mismatch")
    def upper(p):
        if samples==0:
            return None
        rank=math.ceil(samples*p);n=0
        for bound,count in zip(ARCHIVE_STAGE_BOUNDS,counts):
            n+=count
            if n>=rank:
                return bound
        return None
    elapsed=after["totalMs"]-before["totalMs"]
    if elapsed<0:
        raise ValueError("archive stage timer reset")
    return {"samples":samples,"meanMs":elapsed/max(1,samples),"p95UpperMs":upper(.95),"p99UpperMs":upper(.99),
            "lifetimeMaxMs":after["maxMs"],"bucketUpperBoundsMs":ARCHIVE_STAGE_BOUNDS,"counts":counts}

def direct_projection_sample(db,directory,boundary):
    # Independent read-only persisted cursor, bracketed by two monotonically
    # increasing locator watermarks. Each SELECT finishes its read transaction.
    path=directory/"meme-live-locator-v1.sqlite"
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing live locator")
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)) as locator:
        locator.execute("PRAGMA query_only=ON")
        if locator.execute("PRAGMA application_id").fetchone()[0]!=0x4d524c31:
            raise ValueError("foreign locator")
        def high():
            return max(boundary,locator.execute("SELECT coalesce(max(id),0) FROM location").fetchone()[0])
        before=high()
        cursor,checkpoint_hash=db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
        after=high()
        if cursor>boundary:
            found=locator.execute("SELECT sha256 FROM location WHERE id=?",(cursor,)).fetchone()
            hash_matches=found is not None and found[0]==checkpoint_hash
        else:
            hash_matches=None
    def file_bytes(name):
        try:
            return (directory/name).stat().st_size
        except FileNotFoundError:
            return 0
    return {"cursor":cursor,"sourceBefore":before,"sourceAfter":after,"hashMatches":hash_matches,
            "lagLower":max(0,before-cursor),"lagUpper":after-cursor,
            "locatorWalBytes":file_bytes("meme-live-locator-v1.sqlite-wal"),
            "projectionWalBytes":file_bytes("meme-token-v1.sqlite-wal")}

def disk_sample(directory):
    # Linux device counters for the filesystem that actually holds evidence.
    # No process or provider assumptions; absent host telemetry remains null.
    try:
        import os
        dev=os.stat(directory).st_dev
        major,minor=os.major(dev),os.minor(dev)
        for line in Path("/proc/diskstats").read_text().splitlines():
            p=line.split()
            if len(p)>=14 and int(p[0])==major and int(p[1])==minor:
                return {"device":p[2],"writeOps":int(p[7]),"writeSectors":int(p[9]),"writeMs":int(p[10]),"busyMs":int(p[12]),"weightedIoMs":int(p[13])}
    except (OSError,ValueError):
        pass
    return None

def get(route):
    with urllib.request.urlopen(BASE+route,timeout=15) as response:
        return json.load(response)

def legacy_snapshot(directory):
    path=directory/"meme-rust-v1.sqlite"
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing legacy evidence")
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525533:
            raise ValueError("foreign legacy database")
        high=db.execute("SELECT coalesce(max(id),0) FROM receipts").fetchone()[0]
    def stat(p):
        try:
            s=p.stat()
            return {"bytes":s.st_size,"mtimeNs":s.st_mtime_ns}
        except FileNotFoundError:
            return None
    return {"highWater":high,"main":stat(path),"wal":stat(Path(str(path)+"-wal"))}

def expected(rows,asof,span):
    r=[v for v in rows if asof-span<=v[0]<=asof]
    buys=sum(v[1]=="buy" for v in r)
    sells=sum(v[1]=="sell" for v in r)
    priced=[v[6] for v in r if v[6] is not None]
    volume=sum(priced)
    net=sum(v[6] if v[1]=="buy" else -v[6] for v in r if v[6] is not None)
    flow=collections.defaultdict(lambda:{"buys":0,"sells":0,"buyRaw":0,"sellRaw":0,"baseBuyRaw":0,"baseSellRaw":0})
    for _,side,wallet,quote,base,amount,usd in r:
        f=flow[quote]
        if side=="buy":
            f["buys"]+=1;f["buyRaw"]+=int(amount);f["baseBuyRaw"]+=int(base)
        else:
            f["sells"]+=1;f["sellRaw"]+=int(amount);f["baseSellRaw"]+=int(base)
    byquote={k:{field:(str(n) if field.endswith("Raw") else n) for field,n in f.items()} for k,f in flow.items()}
    buyer=collections.defaultdict(float);seller=collections.defaultdict(float);wallet=collections.defaultdict(float)
    buy_sizes=[];sell_sizes=[]
    for _,side,w,_,_,_,usd in r:
        if usd is None:
            continue
        wallet[w]+=usd
        if side=="buy":
            buyer[w]+=usd;buy_sizes.append(usd)
        else:
            seller[w]+=usd;sell_sizes.append(usd)
    buy=sum(buy_sizes);sell=sum(sell_sizes)
    def share(values,total):
        return max(values.values())/total if total>0 and values else None
    quality={"pricedTrades":len(priced),"pricedBuys":len(buy_sizes),"pricedSells":len(sell_sizes),
             "buyUsd":float(buy),"sellUsd":float(sell),"averageTradeUsd":statistics.mean(priced) if priced else None,
             "medianTradeUsd":statistics.median(priced) if priced else None,"largestTradeUsd":max(priced) if priced else None,
             "tradesUnder1Usd":sum(n<1 for n in priced),"tradesUnder5Usd":sum(n<5 for n in priced),
             "buysAtLeast5Usd":sum(n>=5 for n in buy_sizes),"sellsAtLeast5Usd":sum(n>=5 for n in sell_sizes),
             "walletsOnBothSides":len({v[2] for v in r if v[1]=="buy"} & {v[2] for v in r if v[1]=="sell"}),
             "buyerWalletsAtLeast5Usd":sum(n>=5 for n in buyer.values()),"sellerWalletsAtLeast5Usd":sum(n>=5 for n in seller.values()),
             "topWalletPricedVolumeShare":share(wallet,volume),"topBuyerPricedNotionalShare":share(buyer,buy),
             "topSellerPricedNotionalShare":share(seller,sell),"pricedNotionalImbalance":net/volume if volume>0 else None,
             "allTradesPriced":len(priced)==len(r),"genuineParticipantsVerified":False}
    return {"volumeQuality":quality,"buys":buys,"sells":sells,
            "uniqueBuyers":len({v[2] for v in r if v[1]=="buy"}),"uniqueSellers":len({v[2] for v in r if v[1]=="sell"}),
            "canonicalTrades":len(r),"provisionalTrades":0,"rawDurableUnindexedTrades":0,
            "unpricedTrades":len(r)-len(priced),"observedPricedVolumeUsd":volume,
            "volumeUsd":volume if len(priced)==len(r) else None,"netObservedUsd":net if len(priced)==len(r) else None,"byQuote":byquote}

def equivalent(a,b):
    if a is None or b is None:
        return a is None and b is None
    if isinstance(b,dict):
        return isinstance(a,dict) and a.keys()==b.keys() and all(equivalent(a[k],v) for k,v in b.items())
    if isinstance(b,float):
        return isinstance(a,(int,float)) and math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-7)
    return a==b

MEM_LIMITS={"signatures":500000,"candidates":200000,"canonical":250000,"identities":50000,"pools":50000,"oracles":16384}
MEM_STRUCTURES=tuple(MEM_LIMITS)+("poolScope",)
def full_window_counts(db,status):
    at=status["asOfMs"];rowid=status["canonicalRowid"]
    retained,visible=db.execute("SELECT count(*),coalesce(sum(chain_at>=?),0) FROM trade WHERE chain_at BETWEEN ? AND ? AND rowid<=?",
                                (at-300000,at-330000,at,rowid)).fetchone()
    actual={"retained":status["canonicalRetainedTrades"],"visible":status["canonicalTrades"]}
    expected={"retained":retained,"visible":visible}
    return {"asOfMs":at,"canonicalRowid":rowid,"expected":expected,"actual":actual,"passed":actual==expected}

def memory_gates(valid,parities,seconds):
    hot=[s["hot"] for s in valid]
    if not hot or any(s.get("memoryRevision")!="MEM.1-8" for s in hot):
        return {"memoryRevisionAvailable":False},{}
    def bound(s,k):
        return s["limits"]["pools" if k=="poolScope" else k]
    counts=[r["fullWindowCounts"] for r in parities if "fullWindowCounts" in r]
    checks={
        "memoryRevisionAvailable":True,
        "fiveMinuteDurationRequested":seconds>=300,
        "configuredRetentionUnchanged":all(s["retainedWindowMs"]==330000 for s in hot),
        "configuredCapacityAtLeastPlan":all(all(s["limits"][k]>=v for k,v in MEM_LIMITS.items()) for s in hot),
        "allCapacityReasonsReconcile":all(set(s["capacityByStructure"])==set(MEM_STRUCTURES) and sum(s["capacityByStructure"].values())==s["capacityEvictions"] for s in hot),
        "zeroCapacityLoss":all(s["capacityEvictions"]==0 for s in hot),
        "occupancyWithinLimits":all(all(0<=s["occupancy"][k]<=s["peakOccupancy"][k]<=bound(s,k) for k in MEM_STRUCTURES) for s in hot),
        "peakOccupancyMonotonic":all(all(b["peakOccupancy"][k]>=a["peakOccupancy"][k] for k in MEM_STRUCTURES) for a,b in zip(hot,hot[1:])),
        "timeIndexCardinality":all(s["indexCardinalityConsistent"] for s in hot),
        "noCanonicalReseedOutstanding":all(not s["canonicalReseedRequired"] for s in hot),
        "fullCanonicalWindowCounts":bool(counts) and len(counts)==len(parities) and all(x["passed"] for x in counts),
        "rssTelemetryAvailable":all(isinstance(s["rssBytes"],int) and s["rssBytes"]>0 and isinstance(s["peakRssBytes"],int) and s["peakRssBytes"]>0 for s in hot),
    }
    first,last=hot[0],hot[-1]
    metrics={"limits":last["limits"],"finalOccupancy":last["occupancy"],"lifetimePeakOccupancy":last["peakOccupancy"],
             "capacityByStructure":last["capacityByStructure"],"capacityEvictionsDelta":last["capacityEvictions"]-first["capacityEvictions"],
             "fullWindowCountComparisons":len(counts),"fullWindowCountMismatches":sum(not x["passed"] for x in counts),
             "maxSampledRssBytes":max((s["rssBytes"] or 0) for s in hot),
             "lifetimePeakRssBytes":max((s["peakRssBytes"] or 0) for s in hot),
             "maxSampledEstimatedIndexBytes":max(s["estimatedIndexBytes"] for s in hot),
             "canonicalWithoutCandidateDelta":last["canonicalWithoutCandidate"]-first["canonicalWithoutCandidate"],
             "canonicalReseedAttemptsDelta":last["canonicalReseedAttempts"]-first["canonicalReseedAttempts"],
             "canonicalReseedInsertionsDelta":last["canonicalReseedInsertions"]-first["canonicalReseedInsertions"],
             "expiredSignaturesDelta":last["expiredSignatures"]-first["expiredSignatures"],
             "expiredCandidatesDelta":last["expiredCandidates"]-first["expiredCandidates"],
             "expiredCanonicalDelta":last["expiredCanonical"]-first["expiredCanonical"]}
    return checks,metrics

def parity(db,view):
    status=view["status"];asof=view["asOfMs"];watermark=status["canonicalRowid"]
    checked=0;mismatches=[]
    for token in view["tokens"]:
        # Exact fixed rowid upper bound: a later recovered trade can have an older chain timestamp.
        rows=db.execute("SELECT chain_at,side,wallet,quote_symbol,base_raw,quote_raw,usd FROM trade WHERE mint=? AND chain_at BETWEEN ? AND ? AND rowid<=?",
                        (token["mint"],asof-300000,asof,watermark)).fetchall()
        for label,span in WINDOWS.items():
            want=expected(rows,asof,span);actual=token["windows"][label];checked+=1
            for k,v in want.items():
                if not equivalent(actual.get(k),v):
                    mismatches.append({"mint":token["mint"],"window":label,"field":k,"expected":v,"actual":actual.get(k)})
    report={"asOfMs":asof,"canonicalRowid":watermark,"tokensChecked":len(view["tokens"]),
            "windowsChecked":checked,"mismatches":mismatches,"passed":checked>0 and not mismatches}
    if status.get("memoryRevision")=="MEM.1-8":
        report["fullWindowCounts"]=full_window_counts(db,status)
    return report

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--seconds",type=int,default=300)
    p.add_argument("--interval",type=int,default=5)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--tokens",type=int,default=10)
    p.add_argument("--require-hardening",action="store_true",help="exit nonzero unless archive hardening and operational gates pass")
    p.add_argument("--require-arch8",action="store_true",help="also require durable head journal and direct projection measurements")
    p.add_argument("--require-mem",action="store_true",help="require five-minute MEM capacity acceptance plus all ARCH.8 gates")
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.seconds<15 or not 1<=a.interval<a.seconds or not 1<=a.tokens<=30:
        p.error("seconds >= 15, 1 <= interval < seconds, tokens 1..30")
    if a.output.exists():
        p.error("output already exists")
    path=a.directory/"meme-token-v1.sqlite"
    if not path.is_file() or path.is_symlink():
        p.error("missing or unsafe token index")
    samples=[];parities=[];start=time.monotonic()
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535:
            p.error("foreign token index")
        while True:
            sample={"elapsedSeconds":time.monotonic()-start}
            try:
                phase=get("status")
                if phase["phase"] not in ("RUST.5S.3","RUST.5S.3R-ARCHIVE"):
                    raise ValueError("wrong runtime phase")
                sample.update(runtimePhase=phase["phase"],uptimeSeconds=phase["uptimeSeconds"],hot=get("hot-memory"),ingestion=get("ingestion"))
                if phase["phase"]=="RUST.5S.3R-ARCHIVE":
                    sample.update(storage=get("storage"),legacy=legacy_snapshot(a.directory),disk=disk_sample(a.directory))
                    if sample["storage"].get("archiveHeadJournal"):
                        sample["projectionDirect"]=direct_projection_sample(db,a.directory,sample["storage"]["legacyHighWater"])
                        sample["projectionRuntime"]=get("token-intelligence")["projectionProgress"]
                if not parities or sample["elapsedSeconds"]-parities[-1]["elapsedSeconds"]>=30 or sample["elapsedSeconds"]>=a.seconds:
                    view=get("hot-tokens?canonical=1&limit="+str(a.tokens))
                    result=parity(db,view)
                    result["elapsedSeconds"]=sample["elapsedSeconds"]
                    parities.append(result)
            except Exception as exc:
                sample["error"]=type(exc).__name__;sample["errorDetail"]=str(exc)[:300]
            samples.append(sample)
            if time.monotonic()-start>=a.seconds:
                break
            time.sleep(min(a.interval,max(0,a.seconds-(time.monotonic()-start))))
    valid=[s for s in samples if "error" not in s]
    checks={"allSamplesAvailable":len(valid)==len(samples),"enoughSamples":len(valid)>=3}
    metrics={};review=[];archive_checks={};archive_metrics={};hardening_checks={};hardening_metrics={};archive_mode=bool(valid) and valid[0].get("runtimePhase")=="RUST.5S.3R-ARCHIVE"
    if len(valid)>=2:
        first,last=valid[0],valid[-1];x,y=first["hot"],last["hot"];u,v=first["ingestion"],last["ingestion"]
        span=last["elapsedSeconds"]-first["elapsedSeconds"]
        checks.update(
            durationCovered=span>=a.seconds*.95,
            memoryHealthy=all(s["hot"]["enabled"] and s["hot"]["healthy"] for s in valid),
            seedCompleted=all(s["hot"]["seeded"] for s in valid[1:]),
            noCapacityLoss=all(not s["hot"]["canonicalSeedTruncated"] and s["hot"]["capacityEvictions"]==0 for s in valid),
            canonicalProgress=y["canonicalRowid"]>x["canonicalRowid"],
            observedProgress=y["observedCandidates"]>x["observedCandidates"],
            ackProgress=y["durableThroughBatch"]>x["durableThroughBatch"],
            watermarkOrder=all(0<=s["hot"]["durableThroughBatch"]<=s["hot"]["observedBatches"] and s["hot"]["canonicalRowid"]<=s["hot"]["canonicalHighRowid"] for s in valid),
            canonicalCaughtUp=y["canonicalHighRowid"]-y["canonicalRowid"]<=8192,
            noReset=all(q["uptimeSeconds"]>=p["uptimeSeconds"] and q["hot"]["observedBatches"]>=p["hot"]["observedBatches"] for p,q in zip(valid,valid[1:])),
            canonicalWindowParity=bool(parities) and all(r["passed"] for r in parities),
            unresolvedReasonsReconcile=all(sum(s["hot"]["unresolvedByReason"].values())==s["hot"]["unresolvedCandidates"] for s in valid),
            coverageNeverClaimedComplete=all(not s["hot"]["coverageComplete"] for s in valid),
        )
        metrics={"sampleSpanSeconds":span,"newObservedCandidates":y["observedCandidates"]-x["observedCandidates"],
                 "observedBatchesDelta":y["observedBatches"]-x["observedBatches"],"durableBatchesDelta":y["durableThroughBatch"]-x["durableThroughBatch"],
                 "canonicalRowidDelta":y["canonicalRowid"]-x["canonicalRowid"],"canonicalTrades":y["canonicalTrades"],
                 "provisionalCandidates":y["provisionalCandidates"],"unresolvedCandidates":y["unresolvedCandidates"],
                 "maxSampledUncommittedTrades":max(s["hot"]["uncommittedTrades"] for s in valid),
                 "maxSampledRawDurableUnindexedTrades":max(s["hot"]["rawDurableUnindexedTrades"] for s in valid),
                 "lifetimeMaxObserveMs":y["maxObserveMs"],"lifetimeMaxReceiptToMemoryMs":y["maxReceiptToMemoryMs"],
                 "lifetimeMaxReconcileMs":y["maxReconcileMs"],"lifetimeMaxCommitAckMs":v["maxCommitAckMs"],
                 "canonicalWindowsCompared":sum(r["windowsChecked"] for r in parities),
                 "canonicalMismatches":sum(len(r["mismatches"]) for r in parities),
                 "coverageGapsDelta":v["coverageGaps"]-u["coverageGaps"],
                 "fullInputQueueSampleFraction":sum(s["ingestion"]["inputQueueDepth"]>=s["ingestion"]["inputQueueCapacity"] for s in valid)/len(valid),
                 "endHotStatus":y,"targetedIdentityHitsDelta":y["targetedIdentityHits"]-x["targetedIdentityHits"],
                 "targetedPoolHitsDelta":y["targetedPoolHits"]-x["targetedPoolHits"],
                 "unresolvedByReason":y["unresolvedByReason"]}
        receipt_latency=interval_latency(x,y,"receiptToMemoryLatencyBuckets")
        chain_latency=interval_latency(x,y,"chainToMemoryLatencyBuckets")
        metrics["receiptToMemoryInterval"]=receipt_latency
        metrics["chainToMemoryInterval"]=chain_latency
        # Keep live stream and recovered historical details separate. Source
        # counters measure admitted unique candidates, not every websocket frame.
        sources={}
        for source, end in y.get("sourceLatency",{}).items():
            begin=x.get("sourceLatency",{}).get(source,{})
            fields=("eventToReceiptBuckets","receiptToMemoryBuckets","eventToMemoryBuckets")
            sources[source]={k:interval_latency({k:begin.get(k,[0]*11)},end,k) for k in fields}
        metrics["latencyBySource"]=sources
        metrics["sourceLatencySamplesReconcile"]=sum(s["receiptToMemoryBuckets"]["samples"] for s in sources.values())==receipt_latency["samples"]
        live=[s for name,s in sources.items() if name in ("program_log","native_full_transaction") and s["eventToMemoryBuckets"]["samples"]>0]
        metrics["liveEventFreshness5sGatePassed"]=bool(live) and all(s["eventToMemoryBuckets"]["p99UpperMs"] is not None and s["eventToMemoryBuckets"]["p99UpperMs"]<=5000 for s in live)
        metrics["reconnectsDelta"]=v["reconnects"]-u["reconnects"]
        metrics["fullQueueWaitMsDelta"]=v["inputQueueWaitMs"]-u["inputQueueWaitMs"]
        metrics["receiptLatencyGatePassed"]=receipt_latency["samples"]>0 and receipt_latency["p95UpperMs"] is not None and receipt_latency["p95UpperMs"]<=100 and receipt_latency["p99UpperMs"] is not None and receipt_latency["p99UpperMs"]<=250
        metrics["subscriptionsStable"]=all(s["ingestion"]["connected"] and s["ingestion"]["acknowledgedSubscriptions"]==s["ingestion"]["expectedSubscriptions"] for s in valid)
        if archive_mode:
            samples_archive=[s for s in valid if s.get("runtimePhase")=="RUST.5S.3R-ARCHIVE" and "storage" in s and "legacy" in s]
            archive_checks["allArchiveSamples"]=len(samples_archive)==len(valid)
            if samples_archive:
                beginning=samples_archive[0]["storage"];ending=samples_archive[-1]["storage"]
                boundary=beginning["legacyHighWater"]
                archive_checks.update(
                    archiveBackendActive=all(s["storage"]["backend"]=="ZSTD_ARCHIVE_FIRST" and s["storage"]["journalMode"]=="APPEND_ONLY_SEGMENTS" and s["storage"]["synchronous"]=="FULL" for s in samples_archive),
                    archiveHealthy=all(s["storage"]["healthy"] for s in samples_archive),
                    legacyBoundaryStable=all(s["legacy"]["highWater"]==boundary and s["storage"]["legacyHighWater"]==boundary and s["legacy"]==samples_archive[0]["legacy"] for s in samples_archive),
                    noArchiveBatchFailures=ending["batchesFailed"]==beginning["batchesFailed"]==0,
                    archiveReceiptsIncreasing=ending["archiveReceipts"]>beginning["archiveReceipts"],
                    archiveSegmentsIncreasing=ending["archiveSegments"]>beginning["archiveSegments"],
                    archiveIdContinuity=all(s["storage"]["archiveHighWater"]-boundary==s["storage"]["archiveReceipts"] for s in samples_archive),
                    archiveCountersMonotonic=all(all(q["storage"][k]>=p["storage"][k] for k in ("archiveReceipts","archiveSegments","archiveBytes","archiveHighWater")) for p,q in zip(samples_archive,samples_archive[1:])),
                    projectionWithinPublishedBoundary=all(s["hot"]["indexCursor"]<=s["storage"]["archiveHighWater"] for s in samples_archive),
                    projectionCrossedCutover=y["indexCursor"]>boundary,
                    projectionLagControlled=ending["archiveHighWater"]-y["indexCursor"]<=5000,
                )
                archive_metrics={"legacyHighWater":boundary,"archiveHighWater":ending["archiveHighWater"],
                    "archiveReceiptsDelta":ending["archiveReceipts"]-beginning["archiveReceipts"],
                    "archiveSegmentsDelta":ending["archiveSegments"]-beginning["archiveSegments"],
                    "archiveBytesDelta":ending["archiveBytes"]-beginning["archiveBytes"],
                    "archiveReceiptsPerSecond":(ending["archiveReceipts"]-beginning["archiveReceipts"])/max(span,0.001),
                    "archiveBytesPerSecond":(ending["archiveBytes"]-beginning["archiveBytes"])/max(span,0.001),
                    "finalProjectionLagReceipts":ending["archiveHighWater"]-y["indexCursor"],
                    "maxArchivePublishMs":ending["maxArchivePublishMs"],
                    "meanArchivePublishMsPerBatch":(ending["totalArchivePublishMs"]-beginning["totalArchivePublishMs"])/max(1,ending["batchesCommitted"]-beginning["batchesCommitted"]),
                    "meanLocatorWriteMsPerBatch":(ending["totalLocatorWriteMs"]-beginning["totalLocatorWriteMs"])/max(1,ending["batchesCommitted"]-beginning["batchesCommitted"]),
                    "legacyBefore":samples_archive[0]["legacy"],"legacyAfter":samples_archive[-1]["legacy"]}
                direct=[s["projectionDirect"] for s in samples_archive if "projectionDirect" in s]
                if direct:
                    # The previous audit used a 2s dashboard snapshot against
                    # a later storage sample. Use persisted watermarks instead,
                    # keep the old lag as an explicitly separate metric.
                    final=direct[-1]
                    archive_checks.update(
                        directProjectionSamplesComplete=len(direct)==len(samples_archive),
                        projectionWithinPublishedBoundary=all(d["sourceBefore"]<=d["sourceAfter"] and d["lagUpper"]>=0 for d in direct),
                        projectionCrossedCutover=final["cursor"]>boundary,
                        projectionLagControlled=0<=final["lagUpper"]<=5000,
                        directCheckpointHashesMatch=all(d["hashMatches"] is True for d in direct if d["cursor"]>boundary),
                        directCursorMonotonic=all(q["cursor"]>=p["cursor"] for p,q in zip(direct,direct[1:])),
                    )
                    archive_metrics["dashboardLagReceipts"]=archive_metrics["finalProjectionLagReceipts"]
                    archive_metrics["finalProjectionLagReceipts"]=final["lagUpper"]
                    archive_metrics["finalDirectProjection"]=final
                    archive_metrics["projectionLagSampleP95Upper"]=sorted(d["lagUpper"] for d in direct)[math.ceil(.95*len(direct))-1]
                    archive_metrics["projectionLagSampleMaxUpper"]=max(d["lagUpper"] for d in direct)
                if "archiveProfile" in beginning and "archiveProfile" in ending:
                    first_profile=beginning["archiveProfile"];last_profile=ending["archiveProfile"]
                    stage_names=("dedup","encode","appendSync","readback","headSync","locatorInsert","locatorCommit")
                    stages={k:archive_stage_delta(first_profile[k],last_profile[k]) for k in stage_names}
                    packed=ending["archivePackedFrames"]-beginning["archivePackedFrames"]
                    packs=ending["archivePackFiles"]-beginning["archivePackFiles"]
                    hardening_checks.update(
                        packedFrameGrowth=packed>0,
                        allNewSegmentsPacked=packed==archive_metrics["archiveSegmentsDelta"],
                        packFileReduction=0<=packs<packed,
                        noNewPartialTails=ending["archivePartialTailBytes"]==beginning["archivePartialTailBytes"],
                        locatorCheckpointHealthy=ending["locatorCheckpointErrors"]==beginning["locatorCheckpointErrors"]==0,
                        locatorWalControlled=max(s["storage"]["locatorWalBytes"] for s in samples_archive)<256*1024*1024,
                        stageSamplesReconcile=stages["dedup"]["samples"]==ending["batchesCommitted"]-beginning["batchesCommitted"] and all(stages[k]["samples"]==packed for k in stage_names if k!="dedup"),
                    )
                    hardening_metrics={"newPackedFrames":packed,"newPackFiles":packs,"framesPerNewPack":packed/packs if packs else None,
                        "stageLatency":stages,"startupMs":last_profile["startupMs"],"startupReusedFrames":last_profile["startupReusedFrames"],
                        "startupCheckedFrames":last_profile["startupCheckedFrames"],"startupRepairedFrames":last_profile["startupRepairedFrames"],
                        "legacyExactLookupsDelta":last_profile["legacyExactLookups"]-first_profile["legacyExactLookups"],
                        "legacyNegativeSkipsDelta":last_profile["legacyNegativeSkips"]-first_profile["legacyNegativeSkips"],
                        "liveExactLookupsDelta":last_profile["liveExactLookups"]-first_profile["liveExactLookups"],
                        "liveNegativeSkipsDelta":last_profile["liveNegativeSkips"]-first_profile["liveNegativeSkips"],
                        "locatorCheckpointRunsDelta":ending["locatorCheckpointRuns"]-beginning["locatorCheckpointRuns"],
                        "locatorCheckpointBusyDelta":ending["locatorCheckpointBusy"]-beginning["locatorCheckpointBusy"],
                        "locatorWalMaxSampleBytes":max(s["storage"]["locatorWalBytes"] for s in samples_archive),
                        "locatorMaxCheckpointMs":ending["locatorMaxCheckpointMs"]}
                    if direct:
                        profiles=[s["projectionRuntime"] for s in samples_archive if "projectionRuntime" in s]
                        p0,p1=profiles[0],profiles[-1]
                        hardening_checks.update(
                            durableHeadJournalActive=all(s["storage"].get("archiveHeadJournal") is True for s in samples_archive),
                            locatorWalControlled=max(d["locatorWalBytes"] for d in direct)<256*1024*1024,
                            projectionWalControlled=max(d["projectionWalBytes"] for d in direct)<256*1024*1024,
                            projectionCheckpointHealthy=p1["checkpoint"]["errors"]==p0["checkpoint"]["errors"]==0,
                            projectionWriterProgress=p1["writer"]["receiptsApplied"]>p0["writer"]["receiptsApplied"],
                        )
                        hardening_metrics.update(
                            locatorWalMaxSampleBytes=max(d["locatorWalBytes"] for d in direct),
                            projectionWalMaxSampleBytes=max(d["projectionWalBytes"] for d in direct),
                            locatorPendingFramesMax=max(s["storage"].get("locatorPendingFrames",0) for s in samples_archive),
                            locatorCheckpointStage=archive_stage_delta(beginning["locatorCheckpointDuration"],ending["locatorCheckpointDuration"]),
                            projectionStages={k:archive_stage_delta(p0["writer"][k],p1["writer"][k]) for k in ("sourceRead","apply","commit","maintenance")},
                            projectionCheckpointStage=archive_stage_delta(p0["checkpoint"]["duration"],p1["checkpoint"]["duration"]),
                            projectionReceiptsPerSecond=(p1["writer"]["receiptsApplied"]-p0["writer"]["receiptsApplied"])/max(span,.001),
                            projectionCheckpointRunsDelta=p1["checkpoint"]["runs"]-p0["checkpoint"]["runs"],
                            projectionPendingFramesMax=max(s["projectionRuntime"]["checkpoint"]["pendingFrames"] for s in samples_archive if "projectionRuntime" in s),
                        )
                    d0=samples_archive[0].get("disk");d1=samples_archive[-1].get("disk")
                    if d0 and d1 and d0["device"]==d1["device"] and all(d1[k]>=d0[k] for k in ("writeOps","writeSectors","writeMs","busyMs","weightedIoMs")):
                        writes=d1["writeOps"]-d0["writeOps"]
                        hardening_metrics["hostDevice"]={"device":d1["device"],"writeOpsPerSecond":writes/max(span,.001),
                            "writeBytesPerSecond":512*(d1["writeSectors"]-d0["writeSectors"])/max(span,.001),
                            "averageWriteMs":(d1["writeMs"]-d0["writeMs"])/max(writes,1),
                            "busyPct":(d1["busyMs"]-d0["busyMs"])/(max(span,.001)*10),
                            "averageIoQueue":(d1["weightedIoMs"]-d0["weightedIoMs"])/(max(span,.001)*1000)}
        if not metrics["maxSampledUncommittedTrades"]:
            review.append("No uncommitted trade observed in sampled readings; precommit lead not independently demonstrated by this audit.")
        if metrics["coverageGapsDelta"] or metrics["fullInputQueueSampleFraction"]>=.05:
            review.append("Collection pressure persists; hot-memory acceptance is not full operational acceptance.")
        if y["unresolvedCandidates"]:
            review.append("Some live trade candidates lack sufficient token/pool identity evidence.")
    else:
        checks["canonicalWindowParity"]=False
    operational=bool(checks) and all(checks.values()) and bool(metrics) and metrics["coverageGapsDelta"]==0 and metrics["reconnectsDelta"]==0 and metrics["subscriptionsStable"] and metrics["fullInputQueueSampleFraction"]<.05 and 0<=metrics["fullQueueWaitMsDelta"]<metrics["sampleSpanSeconds"]*50 and metrics["receiptLatencyGatePassed"] and metrics["sourceLatencySamplesReconcile"] and metrics["liveEventFreshness5sGatePassed"]
    archive_pass=archive_mode and bool(archive_checks) and all(archive_checks.values()) and all(checks.values())
    hardening_pass=archive_pass and operational and bool(hardening_checks) and all(hardening_checks.values())
    arch8_pass=hardening_pass and hardening_checks.get("durableHeadJournalActive",False) and archive_checks.get("directProjectionSamplesComplete",False)
    memory_checks,memory_metrics=memory_gates(valid,parities,a.seconds)
    mem_pass=arch8_pass and bool(memory_checks) and all(memory_checks.values())
    report={"phase":"RUST.5S.3R-ARCHIVE" if archive_mode else "RUST.5S.3R","scope":"REAL_HOT_MEMORY_AND_CANONICAL_PARITY","checks":checks,"metrics":metrics,
            "archiveChecks":archive_checks,"archiveMetrics":archive_metrics,"archiveCutoverPassed":archive_pass,
            "archiveOperationalGatePassed":archive_pass and operational,
            "archiveHardeningChecks":hardening_checks,"archiveHardeningMetrics":hardening_metrics,"archiveHardeningPassed":hardening_pass,
            "sustainedHardeningGatePassed":hardening_pass and a.seconds>=1800,
            "arch8Passed":arch8_pass,"memoryChecks":memory_checks,"memoryMetrics":memory_metrics,"mem5mPassed":mem_pass,
            "reviewFlags":review,"hotMemoryPassed":all(checks.values()),"queueAndGapGatePassed":operational,"fullOperationalAcceptance":False,
            "samples":samples,"parity":parities}
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:
        json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in report.items() if k not in ("samples","parity")},indent=2))
    if a.require_mem:
        return 0 if mem_pass else 1
    if a.require_arch8:
        return 0 if arch8_pass else 1
    if a.require_hardening:
        return 0 if hardening_pass else 1
    return 0 if report["hotMemoryPassed"] and (not archive_mode or archive_pass) else 1

if __name__=="__main__":
    raise SystemExit(main())
