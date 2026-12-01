#!/usr/bin/env python3
"""RUST.7I.1A: retained fee-liability evidence inventory, not spendable liquidity."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
PARENT="aa8583c972c5e6fb980797db7c9e1d9633724edd"
QUALIFIED="e4565b0f592f2d565fba66ab05fc99f5cc3de533fbedbe0760f5a4b7d0e40881"
PHASE="RUST.7I.1A"
spec=importlib.util.spec_from_file_location("qualified",HERE/"rust7cd-qualified-native.py")
q=importlib.util.module_from_spec(spec);spec.loader.exec_module(q)
r=q.r;h=q.h;d=r.d
ZERO=d.ZERO
FIELDS=("creator_fee_unclaimed","holder_rewards","holder_rewards_bps","buyback_fee","buyback_fee_basis_points","virtual_quote_reserves","can_boost","coin_creator","protocol_fee_recipient","protocol_fee_recipient_token_account")
SETTLEMENT=("CollectCoinCreatorFeeEvent","SweepPoolFeeEvent","ClaimCashbackEvent","BoostBuyAndBurnEvent","InitBoostEvent","SetBoostAuthorityEvent","UpdateFeeConfigEvent","UpdateCreatorFeeConfigEvent","CreateConfigEvent","MigratePoolCoinCreatorEvent","SetBondingCurveCoinCreatorEvent","SetMetaplexCoinCreatorEvent","AdminCtoPoolEvent","ReservedFeeRecipientsEvent","DisableEvent")
LIMIT=200000

def retained_candidate(w,v):
    f=w["fields"];ix=f.get("ix_name");lp,protocol,creator,cashback=v["fees"]
    bb=d.raw(f,"buyback_fee")
    # Same limited routing cohort observed in B.1, not a universal protocol rule.
    if bb is None or bb>protocol:return None
    recipient=f.get("protocol_fee_recipient")
    if not isinstance(recipient,str) or not recipient:return None
    if recipient==ZERO:
        if cashback or not (w["side"]=="buy" and ix=="multi_hop_swap" or isinstance(ix,str) and ix.endswith("_v2")):return None
        if ix=="multi_hop_swap" and (w["side"]!="buy" or lp or creator):return None
        return {"protocolRetained":protocol-bb,"creatorRetained":creator,"lp":lp,
                "vaultDelta":v["payment"]-bb if w["side"]=="buy" else -(v["payment"]+bb)}
    return {"protocolRetained":0,"creatorRetained":0,"lp":lp,
            "vaultDelta":v["gross"]+lp if w["side"]=="buy" else -(v["gross"]-lp)}

def field_values(f):
    return {k:f.get(k) for k in FIELDS}

def observe(w):
    f=w["fields"];v,checks=r.evaluate(w,r.calculate)
    if v is None or not all(checks.values()):raise ValueError("frozen event mismatch")
    x,y,rb,rq=map(int,w["reserveState"]);unclaimed=d.raw(f,"creator_fee_unclaimed")
    c=retained_candidate(w,v)
    return {"eventKey":w["eventKey"],"signature":w["signature"],"pool":w["pair"],"mint":w["mint"],
            "quote":w["quoteSymbol"],"side":w["side"],"slot":w["slot"],"receipt":w["receiptId"],
            "received":w["receivedAtMs"],"chain":w["chainAtMs"],"base":int(w["baseRaw"]),
            "preBase":x,"rawQuote":rq,"effectiveQuote":y,"offset":y-rq,
            "creatorUnclaimed":unclaimed,"creatorFee":v["fees"][2],"candidate":c,
            "fields":field_values(f)}

def compare(prev,cur):
    if prev["slot"]>=cur["slot"] or prev["receipt"]>=cur["receipt"] or prev["received"]>cur["received"] or prev["chain"]>cur["chain"]:return None
    # Do not assert adjacent blockchain execution: merely neighboring retained observations.
    p=prev["creatorUnclaimed"];c=cur["creatorUnclaimed"]
    if p is None or c is None:return None
    step=c-p
    prior=prev["candidate"];now=cur["candidate"]
    same_creator=bool(prev["fields"]["coin_creator"]) and prev["fields"]["coin_creator"]==cur["fields"]["coin_creator"]
    return {"previousEventKey":prev["eventKey"],"eventKey":cur["eventKey"],"pool":cur["pool"],"quote":cur["quote"],
            "slotGap":cur["slot"]-prev["slot"],"counterDelta":step,"sameReportedCreator":same_creator,
            "matchesPreviousRetainedCreator":prior is not None and same_creator and step==prior["creatorRetained"],
            "matchesCurrentRetainedCreator":now is not None and same_creator and step==now["creatorRetained"],
            "previousRetentionAvailable":prior is not None,"currentRetentionAvailable":now is not None,
            "baseTransitionMatches":cur["preBase"]==prev["preBase"]+(-prev["base"] if prev["side"]=="buy" else prev["base"]),
            "quoteTransitionMatches":prior is not None and cur["rawQuote"]==prev["rawQuote"]+prior["vaultDelta"],
            "contiguousExecutionVerified":False}

def summarize(rows):
    counts=collections.Counter();groups=collections.defaultdict(collections.Counter)
    prior={};transitions=collections.Counter();examples=[];decreases=[];pools=set()
    for w in rows:
        o=observe(w);f=o["fields"];pools.add(o["pool"])
        key=(o["quote"],o["side"],"DEFAULT" if f["protocol_fee_recipient"]==ZERO else "OTHER_OR_UNKNOWN",
             "BOOST" if f["can_boost"] is True else "NO_BOOST" if f["can_boost"] is False else "UNKNOWN_BOOST")
        for c in (counts,groups[key]):
            c["rows"]+=1
            for name in FIELDS:c[name+":present"]+=int(f[name] is not None)
            u=o["creatorUnclaimed"]
            c["creatorCounterAvailable"]+=int(u is not None)
            c["creatorCounterPositive"]+=int(u is not None and u>0)
            c["creatorCounterExceedsRawQuote"]+=int(u is not None and u>o["rawQuote"])
            c["offsetNegative"]+=int(o["offset"]<0);c["offsetPositive"]+=int(o["offset"]>0);c["offsetZero"]+=int(o["offset"]==0)
            c["offsetEqualsNegativeCreatorCounter"]+=int(u is not None and o["offset"]==-u)
            c["nonzeroCreatorCounterMatchesNegativeOffset"]+=int(u is not None and u>0 and o["offset"]==-u)
            c["retentionCandidateAvailable"]+=int(o["candidate"] is not None)
            c["retainedCreatorPositive"]+=int(o["candidate"] is not None and o["candidate"]["creatorRetained"]>0)
            c["holderRewardsPositive"]+=int((d.raw(f,"holder_rewards") or 0)>0)
        group=(o["pool"],o["quote"]);p=prior.get(group)
        if p is not None:
            z=compare(p,o)
            if z is not None:
                transitions["orderedCounterPairs"]+=1
                for k in ("sameReportedCreator","matchesPreviousRetainedCreator","matchesCurrentRetainedCreator","previousRetentionAvailable","currentRetentionAvailable","baseTransitionMatches","quoteTransitionMatches"):transitions[k]+=int(z[k])
                transitions["bothReserveTransitionsMatch"]+=int(z["baseTransitionMatches"] and z["quoteTransitionMatches"])
                if z["counterDelta"]<0:
                    transitions["counterDecreases"]+=1
                    if len(decreases)<20:decreases.append({"previous":p,"current":o,"comparison":z})
                if z["counterDelta"]!=0 and len(examples)<30:examples.append({"previous":p,"current":o,"comparison":z})
        prior[group]=o
    return {"counts":dict(counts),"poolCount":len(pools),"cohorts":[{"quote":k[0],"side":k[1],"recipientClass":k[2],"boostClass":k[3],**v} for k,v in sorted(groups.items())],
            "neighborTransitions":dict(transitions),"counterChangeExamples":examples,"counterDecreaseExamples":decreases,
            "latestByPool":prior}

def vault_inventory(db,s,latest):
    # Restrict to this frozen five-minute receipt/receive-time window. No later snapshot as a substitute.
    counts=collections.Counter();examples=[];seen=set()
    query="""SELECT receipt_id,pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history
             WHERE received>? AND received<=? AND receipt_id<=? ORDER BY received,receipt_id LIMIT ?"""
    for row in db.execute(query,(s["asOfMs"]-300000,s["asOfMs"],s["projectionCursor"],LIMIT+1)):
        counts["rows"]+=1
        if counts["rows"]>LIMIT:raise ValueError("vault inventory row budget")
        receipt,pool,mint,quote,b,qq,slot,received=row
        symbol="SOL" if quote in (ZERO,"So11111111111111111111111111111111111111112") else "USDC" if quote=="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" else None
        o=latest.get((pool,symbol))
        if o is None or o["mint"]!=mint:continue
        counts["matchingObservedPoolRows"]+=1;seen.add(pool)
        if slot<=o["slot"] or receipt<=o["receipt"] or received<o["received"]:continue
        counts["strictlyLaterThanLastTradeWitness"]+=1
        c=o["candidate"];expected=o["rawQuote"]+c["vaultDelta"] if c else None
        expected_base=o["preBase"]+(-o["base"] if o["side"]=="buy" else o["base"])
        counts["baseEndpointMatchesCandidate"]+=int(int(b)==expected_base)
        counts["quoteEndpointMatchesCandidate"]+=int(expected is not None and int(qq)==expected)
        if len(examples)<24:examples.append({"trade":o,"vault":{"receipt":receipt,"slot":slot,"received":received,"baseRaw":b,"quoteRaw":qq},
                                             "expectedBase":expected_base,"expectedQuote":expected,"interveningActivityExcluded":False})
    return {"counts":dict(counts),"distinctObservedPools":len(seen),"examples":examples,
            "sameBankStateVerified":False,"spendabilityVerified":False}

def schema_inventory(db,s):
    schema=json.loads((HERE.parent/"rust/decoder/schema.json").read_text())
    known=set(schema["known"]["pumpswap"].values());decoded=set(schema["schemas"]["pumpswap"])
    for variant in schema["variants"]["pumpswap"]:decoded.update(variant["schemas"])
    # Count projected event names only. Unsupported/discarded events are not proof of absence.
    counts=collections.Counter();states=collections.Counter();n=0
    # Drive bounded read by trade-window time is unavailable for event index;
    # restrict receipt range to the frozen snapshot interval via earlier checkpoint.
    for name,state in db.execute("""SELECT name,state FROM event WHERE program='pumpswap'
          AND received>? AND received<=? AND receipt_id<=? LIMIT ?""",
          (s["asOfMs"]-300000,s["asOfMs"],s["projectionCursor"],LIMIT+1)):
        n+=1
        if n>LIMIT:raise ValueError("event inventory row budget")
        counts[name]+=1;states[state]+=1
    return {"projectedRows":n,"projectedNames":dict(counts),"projectedStates":dict(states),
            "settlementAndConfigEvents":[{"name":k,"knownDiscriminator":k in known,"decodedLayoutAvailable":k in decoded,
                                          "projectedRows":counts[k]} for k in SETTLEMENT],
            "settlementCoverageVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--qualified",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    if h.digest(args.qualified.read_bytes())!=QUALIFIED:raise ValueError("wrong qualified report")
    for name in ("scripts/rust7cd-qualified-native.py","rust/decoder/schema.json"):
        if (HERE.parent/name).read_bytes()!=subprocess.check_output(["git","show",PARENT+":"+name],cwd=HERE.parent):raise ValueError("frozen helper/schema changed")
    manifest=q.plan(args);report=h.read_json(args.qualified);s=manifest["snapshot"]
    # Reconstruct exact fresh population with earlier signatures and watermarks excluded.
    with h.readonly(args.directory) as db:
        first,s1,slot1,_,_=r.scan(db,report["original"]["snapshot"])
        second,s2,slot2,_,_=r.scan(db,report["failedHoldout"]["snapshot"],first["snapshot"],s1,slot1)
        old=second["snapshot"];excluded=s1|s2;slot=max(slot1,slot2)
        import hashlib
        member=hashlib.sha256()
        def rows():
            for rid,w in r.rows(db,s):
                if w["signature"] in excluded or w["slot"]<=slot or rid<=old["canonicalRowid"] or w["receiptId"]<=old["projectionCursor"]:continue
                member.update(h.stable(w)+b"\n");yield w
        out=summarize(rows())
        if out["counts"]["rows"]!=25789 or member.hexdigest()!=manifest["membershipSha256"]:raise ValueError("membership mismatch")
        vault=vault_inventory(db,s,out.pop("latestByPool"));schemas=schema_inventory(db,s)
    result={"phase":PHASE,"snapshot":s,"membershipSha256":manifest["membershipSha256"],"qualifiedSha256":QUALIFIED,
            **out,"vaultInventory":vault,"schemaInventory":schemas,"inventoryPassed":True,
            "feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,
            "limitations":["Reported creator counter phase and aggregate liability semantics unverified; never subtract it as a proven reserve deduction.",
              "Neighboring observed events may omit intervening swaps, settlements or configuration changes.",
              "Vault witnesses are not atomic with trade events; matching transitions are diagnostic only.",
              "Known event discriminators without decoded layouts are evidence gaps, not zero activity. No RPC or database mutation."]}
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,result)
    brief={k:v for k,v in result.items() if k not in ("cohorts","counterChangeExamples","counterDecreaseExamples","vaultInventory")}
    brief["vaultInventory"]={k:v for k,v in vault.items() if k!="examples"}
    print(json.dumps(brief|{"report":str(args.output)},indent=2))
if __name__=="__main__":main()
