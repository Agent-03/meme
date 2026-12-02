#!/usr/bin/env python3
"""RUST.7I.1C.1: receipt deduplication and observed pool counter conservation.
Endpoint associations only. Never infer bucket roles or spendability from matches.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("holdout",HERE/"rust7cd-holdout.py")
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
AFTER=11264769
THROUGH=11764769
HASH="9be76a5272cf26a91c7a3b7d1f2be062fbd4df724079d0cda8c3bd591c406833"
BLOB="d907b16a91f035aeb3c3182bfa0972a91bf23a86"
EXPECTED={"BoostBuyAndBurnEvent":188,"ClaimCashbackEvent":16,"CollectCoinCreatorFeeEvent":15,"InitBoostEvent":4,"SweepPoolFeeEvent":1672}
LIMIT=200000

def u64(v):
    if isinstance(v,bool) or not isinstance(v,(str,int)) or isinstance(v,str) and not v.isdecimal():raise ValueError("invalid raw integer")
    n=int(v)
    if not 0<=n<2**64:raise ValueError("raw integer bounds")
    return n

def slot_number(value):
    """Archive Receipt.slot is Option<String>; account and SQLite slots are integers."""
    if type(value)==int:
        n=value
    elif type(value)==str and value and len(value)<=19 and value.isascii() and value.isdecimal():
        n=int(value)
        if str(n)!=value:return None
    else:return None
    return n if 0<=n<=2**63-1 else None

def read_witness(path,db):
    pools=[];receipts=[];summary=None;last=AFTER;counts=collections.Counter();digest=hashlib.sha256()
    with path.open("rb") as f:
        for line in f:
            digest.update(line)
            if len(line)>2_000_000 or summary is not None:raise ValueError("invalid witness stream")
            z=json.loads(line)
            if z["type"]=="SUMMARY":summary=z;continue
            rid=z["receiptId"]
            if not last<rid<=THROUGH or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("receipt provenance mismatch")
            last=rid
            if z["type"]=="POOL_WITNESS":pools.append(z)
            elif z["type"]=="FEE_EVENTS":
                for e in z["report"]["events"]:
                    if e["program"]!="pumpswap" or e["schemaBlob"]!=BLOB:raise ValueError("unexpected event schema")
                    counts[e["name"]]+=1
                receipts.append(z)
            else:raise ValueError("unknown witness record")
    if summary is None or summary.get("phase")!="RUST.7I.1B" or summary.get("afterExclusive")!=AFTER or summary.get("throughInclusive")!=THROUGH or summary.get("checkpointHash")!=HASH or summary.get("receiptsScanned")!=500000:raise ValueError("wrong witness summary")
    if counts!=EXPECTED or counts!=summary["feeEventOccurrencesByReceipt"] or len(pools)!=1900 or summary["poolLayoutCandidates"]!=1900 or summary["rejectedTargetPayloads"]!=0:raise ValueError("witness population mismatch")
    return pools,receipts,summary,digest.hexdigest()

def deduplicate(receipts):
    groups=collections.defaultdict(list);blocked=[];counts=collections.Counter()
    for z in receipts:
        sig=z.get("signature");slot=slot_number(z.get("slot"))
        if len(h.native.decode(sig))!=64 or slot is None:
            counts["invalidIdentityReceipts"]+=1;blocked.append(z|{"slot":slot});continue
        counts["archiveStringSlotsNormalized"]+=int(type(z.get("slot"))==str)
        groups[sig].append(z|{"slot":slot})
    events=[]
    for sig,rows in groups.items():
        first=rows[0];slot=first["slot"]
        def multiset(z):return collections.Counter((e["name"],e["payload"]) for e in z["report"]["events"])
        c=multiset(first)
        if any(z["slot"]!=slot or multiset(z)!=c or z["report"]["truncated"] or z["report"]["failedInvocation"] or z["report"]["mixedOrderUnverified"] or z["report"]["rejected"] for z in rows):
            counts["ambiguousSignatures"]+=1;blocked.extend(rows);continue
        counts["acceptedSignatures"]+=1;counts["duplicateReceiptsCollapsed"]+=len(rows)-1
        for ordinal,e in enumerate(first["report"]["events"]):
            events.append({"signature":sig,"slot":slot,"receiptIds":[z["receiptId"] for z in rows],"ordinal":ordinal,**e})
    return events,blocked,dict(counts)

def snapshot(z,db):
    w=z["witness"]
    if w["status"]!="PINNED_POOL_COUNTER_CANDIDATE":return None,"LAYOUT_UNAVAILABLE"
    rid=z["receiptId"];f=w["poolLayout"]["fields"];slot=w["slot"]
    receipt_slot=slot_number(z.get("slot"))
    if type(slot)!=int or receipt_slot is None or slot!=receipt_slot:return None,"SLOT_PROVENANCE_MISMATCH"
    if w["poolLayout"]["schemaBlob"]!=BLOB or w["sameRpcResponseContext"] is not True:return None,"PROVENANCE_MISMATCH"
    protocol=u64(w["protocolCounterRaw"]);creator=u64(w["creatorCounterRaw"]);q=u64(w["rawQuoteVault"]);b=u64(w["rawBaseVault"])
    if (protocol,creator)!=(u64(f["protocol_fees"]),u64(f["creator_fees"])):return None,"COUNTER_MISMATCH"
    expected=(w["pool"],w["mint"],w["quoteMint"],str(b),str(q),slot,w["receivedAtMs"])
    row=db.execute("SELECT pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history WHERE receipt_id=?",(rid,)).fetchone()
    if row!=expected:return None,"PROJECTED_VAULT_MISSING" if row is None else "PROJECTED_VAULT_MISMATCH"
    return {"receipt":rid,"slot":slot,"pool":w["pool"],"mint":w["mint"],"quote":w["quoteMint"],"base":b,"rawQuote":q,
            "protocol":protocol,"creator":creator,"offset":int(f["virtual_quote_reserves"]),
            "coinCreator":f["coin_creator"],"layout":w["poolLayout"]["layout"]},"MATCHED"

def isolated_sweep(p,c,e):
    """No bucket assignment: test both counter patterns independently."""
    f=e["fields"];amount=u64(f["amount"]);bucket=f["bucket"]
    if type(bucket)!=int or not 0<=bucket<=255:raise ValueError("invalid bucket")
    dp=c["protocol"]-p["protocol"];dc=c["creator"]-p["creator"];dq=c["rawQuote"]-p["rawQuote"]
    base=c["base"]-p["base"]
    role="ZERO_AMOUNT" if amount==0 else "PROTOCOL_COUNTER_PATTERN" if dp==-amount and dc==0 else "CREATOR_COUNTER_PATTERN" if dc==-amount and dp==0 else "OTHER_COUNTER_PATTERN"
    return {"bucket":bucket,"amount":amount,"pattern":role,"protocolDelta":dp,"creatorDelta":dc,"rawQuoteDelta":dq,
            "baseDelta":base,"vaultDecreaseMatches":dq==-amount,"baseUnchanged":base==0,
            "virtualOffsetUnchanged":p["offset"]==c["offset"],"adjustedQuoteUnchanged":dq-dp-dc==0,
            "positiveSingleCounterAndVaultMatch":amount>0 and role in ("PROTOCOL_COUNTER_PATTERN","CREATOR_COUNTER_PATTERN") and dq==-amount and base==0,
            "bucketRoleVerified":False,"contiguousExecutionVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--witness",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    counts=collections.Counter();buckets=collections.defaultdict(collections.Counter);amounts=collections.defaultdict(lambda:[0,0])
    cross=collections.defaultdict(collections.Counter);by_pool=collections.defaultdict(list);rejected_witnesses=[]
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,THROUGH)!=HASH:raise ValueError("checkpoint mismatch")
        raw,receipts,summary,digest=read_witness(args.witness,db)
        events,blocked,dedup=deduplicate(receipts)
        for z in raw:
            s,status=snapshot(z,db);counts[status]+=1
            if s is None:
                if len(rejected_witnesses)<20:
                    w=z["witness"]
                    projected=db.execute("SELECT pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history WHERE receipt_id=?",(z["receiptId"],)).fetchone()
                    rejected_witnesses.append({"receiptId":z["receiptId"],"status":status,"archiveSlot":z.get("slot"),
                        "witnessSlot":w.get("slot"),"witnessFields":[w.get(k) for k in ("pool","mint","quoteMint","rawBaseVault","rawQuoteVault","slot","receivedAtMs")],
                        "projectedFields":projected})
                continue
            counts["archiveStringSlotsNormalized"]+=int(type(z.get("slot"))==str)
            by_pool[s["pool"]].append(s)
            counts["positiveProtocolCounter"]+=int(s["protocol"]>0);counts["positiveCreatorCounter"]+=int(s["creator"]>0)
            counts["bothCountersWithinRawQuote"]+=int(s["protocol"]+s["creator"]<=s["rawQuote"])
            counts["negativeAdjustedQuoteHypothesis"]+=int(s["protocol"]+s["creator"]>s["rawQuote"])
        ev_by_pool=collections.defaultdict(list);blocked_by_pool=collections.defaultdict(list);event_counts=collections.Counter()
        for e in events:
            event_counts[e["name"]]+=1;f=e["fields"]
            if f.get("pool"):ev_by_pool[f["pool"]].append(e)
            if e["name"]=="SweepPoolFeeEvent":
                bucket=f["bucket"]
                if type(bucket)!=int or not 0<=bucket<=255:raise ValueError("invalid bucket")
                amount=u64(f["amount"]);key=(f["quote_mint"],bucket)
                buckets[key]["sweeps"]+=1;buckets[key]["positive"]+=int(amount>0)
                amounts[key][0]+=amount;amounts[key][1]=max(amounts[key][1],amount)
        for z in blocked:
            for e in z["report"]["events"]:
                if e["fields"].get("pool"):blocked_by_pool[e["fields"]["pool"]].append(z.get("slot"))
        all_snapshots=[s for v in by_pool.values() for s in v]
        # Preserve a diagnostic report even when all witnesses are rejected.
        lo=min((s["slot"] for s in all_snapshots),default=1)
        hi=max((s["slot"] for s in all_snapshots),default=0)
        market=collections.defaultdict(list);market_counts=collections.Counter()
        for name,slot,body in db.execute("""SELECT name,slot,body FROM event WHERE program='pumpswap' AND slot>=? AND slot<=? AND receipt_id<=? LIMIT ?""",(lo,hi,THROUGH,LIMIT+1)):
            market_counts["rows"]+=1
            if market_counts["rows"]>LIMIT:raise ValueError("market row budget exceeded")
            f=json.loads(body).get("fields",{});pool=f.get("pool")
            if isinstance(pool,str) and pool in by_pool:market[pool].append(slot)
            elif not pool:market_counts["poolUnresolved"]+=1
        intervals=[];interval_counts=collections.Counter()
        for pool,ss in by_pool.items():
            ss.sort(key=lambda s:s["receipt"])
            for prev,cur in zip(ss,ss[1:]):
                interval_counts["neighborPairs"]+=1
                if prev["slot"]>=cur["slot"] or prev["quote"]!=cur["quote"] or prev["mint"]!=cur["mint"] or prev["coinCreator"]!=cur["coinCreator"]:
                    interval_counts["orderOrIdentityUnavailable"]+=1;continue
                interval_counts["strictSlotPairs"]+=1
                a,b=prev["slot"],cur["slot"]
                ee=[e for e in ev_by_pool[pool] if a<=e["slot"]<=b]
                sw=[e for e in ee if e["name"]=="SweepPoolFeeEvent"]
                if not sw:continue
                interval_counts["sweepBearingPairs"]+=1
                # Inclusive slot checks exclude uncertain account/event ordering at endpoints.
                if any(x is None or type(x)!=int or a<=x<=b for x in blocked_by_pool[pool]):
                    interval_counts["ambiguousReceiptPairs"]+=1;continue
                if any(not a<e["slot"]<b for e in ee):
                    interval_counts["boundarySlotPairs"]+=1;continue
                if any(a<=slot<=b for slot in market[pool]):
                    interval_counts["observedMarketActivityPairs"]+=1;continue
                if len(ee)!=1 or len(sw)!=1:
                    interval_counts["otherOrMultipleFeeEventsPairs"]+=1;continue
                e=sw[0];f=e["fields"]
                if f["base_mint"]!=cur["mint"] or f["quote_mint"]!=cur["quote"]:
                    interval_counts["sweepIdentityMismatch"]+=1;continue
                interval_counts["isolatedObservedSweepPairs"]+=1
                z=isolated_sweep(prev,cur,e);key=(cur["quote"],z["bucket"])
                cross[key][z["pattern"]]+=1
                for k in ("vaultDecreaseMatches","baseUnchanged","virtualOffsetUnchanged","adjustedQuoteUnchanged","positiveSingleCounterAndVaultMatch"):
                    cross[key][k]+=int(z[k]);interval_counts[k]+=int(z[k])
                intervals.append({"previous":prev,"current":cur,"sweep":e,"comparison":z})
    out={"phase":"RUST.7I.1C.1","sourceSha256":digest,"sourceSummary":summary,"witnessCounts":dict(counts),"matchedPools":len(by_pool),
         "deduplication":dedup,"acceptedEventOccurrences":dict(event_counts),"marketInventory":dict(market_counts),
         "sweepBuckets":[{"quoteMint":k[0],"bucket":k[1],**v,"sumAmountRaw":str(amounts[k][0]),"maxAmountRaw":str(amounts[k][1])} for k,v in sorted(buckets.items())],
         "intervalCounts":dict(interval_counts),"isolatedSweepPatterns":[{"quoteMint":k[0],"bucket":k[1],**v} for k,v in sorted(cross.items())],
         "intervals":intervals,"rejectedWitnessExamples":rejected_witnesses,"inventoryPassed":counts["MATCHED"]==1900 and not counts["PROJECTED_VAULT_MISMATCH"],
         "bucketRoleVerified":False,"feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"coverageComplete":False,"feeScheduleVerified":False,"executionReady":False,
         "limitations":["Receipt hashes bind archive provenance but do not independently authenticate every derived witness field; vault rows cross-checked.",
                        "Identical event payload multisets with same signature and slot collapse across complete receipts; repeated occurrences within one receipt preserved.",
                        "Isolated means no other observed pool activity in the compared strict slot interval, not verified execution continuity. Truncated/unretained receipts and unprojected activity remain gaps.",
                        "No bucket mapping inferred from matching residuals. Counters and raw-minus-counters are hypotheses. No RPC or projection mutations."]}
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("intervals","sourceSummary")}|{"report":str(args.output)},indent=2))
    return 0 if out["inventoryPassed"] else 1
if __name__=="__main__":raise SystemExit(main())
