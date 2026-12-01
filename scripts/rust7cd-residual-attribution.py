#!/usr/bin/env python3
"""RUST.7CD-R1.3B.2R — scoped accumulator closure and outer-route residual evidence.
No RPC or pricing changes. Do not inject unexplained endpoint residuals as transfers.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
PARENT="e0c33bfee8ff4ac9e6242870698faf1c8f7da24f"
PHASE="RUST.7CD-R1.3B.2R"
spec=importlib.util.spec_from_file_location("ledger",HERE/"rust7cd-lamport-ledger.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a=m.a;h=m.h;n=m.n;q=m.q;rpc=m.rpc
FLASH="FLASHX8DrLbgeR8FcfNV1F5krxYcYMUdBkrP1EPBtxB9"
CLOSE=hashlib.sha256(b"global:close_user_volume_accumulator").digest()[:8]
EXPECTED_REPORT_HASH="90bd7d161ba7ba918fb0b5ba18f2359088712376fb451f929fe7657da589eeb2"

def close_candidates(tx,w,L):
    seq=n.flatten(tx);keys=m.keys_for(tx);meta=tx["meta"];user=w["fields"].get("user")
    candidates=[]
    for x in seq:
        if x["ix"].get("programId")!=n.AMM or x["payload"]!=CLOSE:continue
        acc=x["ix"].get("accounts") or []
        if len(acc)!=4 or acc[0]!=user or acc[3]!=n.AMM or acc[1]==user:continue
        target=acc[1];pos=m.position(x)
        if keys.count(target)!=1 or target not in keys:continue
        idx=keys.index(target)
        if meta["preBalances"][idx]!=0 or meta["postBalances"][idx]!=0:continue
        if any(b["accountIndex"]==idx for k in ("preTokenBalances","postTokenBalances") for b in meta.get(k,[])):continue
        if meta.get("logMessages",[]).count("Program log: Instruction: CloseUserVolumeAccumulator")!=1:continue
        if sum(y["ix"].get("programId")==n.AMM and y["payload"]==CLOSE for y in seq)!=1:continue
        alloc=[];assign=[];claim=[]
        for y in seq:
            if y["outer"]!=x["outer"] or m.position(y)>=pos:continue
            p,t,i=m.parsed(y)
            if p==m.SYSTEM and t=="allocate" and i.get("account")==target and i.get("space")==137:alloc.append(y)
            if p==m.SYSTEM and t=="assign" and i.get("account")==target and i.get("owner")==n.AMM:assign.append(y)
            if p==n.AMM and y["payload"]==hashlib.sha256(b"global:claim_cashback").digest()[:8] and (y["ix"].get("accounts") or [])[:2]==[user,target]:claim.append(y)
        if len(alloc)!=1 or len(assign)!=1 or len(claim)!=1 or not m.position(alloc[0])<m.position(assign[0])<m.position(claim[0])<pos:continue
        touching=[v for v in L["moves"] if target in (v["source"],v["destination"])]
        if len(touching)!=1:continue
        v=touching[0]
        if v["kind"]!="transfer" or v["source"]!=user or v["destination"]!=target or tuple(v["position"])>=m.position(alloc[0]) or v["amount"]<=0:continue
        # Amount is from the explicit funding instruction, never from the residual.
        candidates.append({"position":pos,"kind":"PUMPSWAP_ACCUMULATOR_CLOSE_CANDIDATE","source":target,"destination":user,"amount":v["amount"],
                           "fundingPosition":v["position"],"allocationPosition":m.position(alloc[0]),"assignmentPosition":m.position(assign[0]),"claimPosition":m.position(claim[0])})
    return candidates

def replay(tx,L,extra):
    keys=m.keys_for(tx);meta=tx["meta"];bal=dict(zip(keys,map(m.raw,meta["preBalances"])))
    expected=dict(zip(keys,map(m.raw,meta["postBalances"])))
    moves=sorted(L["moves"]+extra,key=lambda v:tuple(v["position"]))
    if len({tuple(v["position"]) for v in moves})!=len(moves):raise ValueError("duplicate movement position")
    issues=[]
    for v in moves:
        src,dst,amt=v["source"],v["destination"],m.raw(v["amount"])
        if bal[src]<amt:issues.append({"position":v["position"],"reason":"NEGATIVE_BALANCE"})
        if v["kind"] in ("TOKEN_CLOSE_REFUND","PUMPSWAP_ACCUMULATOR_CLOSE_CANDIDATE") and bal[src]!=amt:
            issues.append({"position":v["position"],"reason":"CLOSURE_AMOUNT_MISMATCH"})
        bal[src]-=amt
        if dst is not None:bal[dst]+=amt
    residual={k:expected[k]-bal[k] for k in keys if expected[k]!=bal[k]}
    return {"moves":moves,"endpointResiduals":residual,"issues":issues,"endpointExact":not residual and not issues}

def flash_observation(tx,w,L,role):
    seq=n.flatten(tx);res=L["endpointResiduals"]
    if not res:return None
    # Identify layout and funding by fixed instruction account positions,
    # not by searching for any accounts with matching residual values.
    payload=n.CPI+bytes.fromhex(w["nativeEventPayload"]);events=[x for x in seq if x["payload"]==payload]
    if len(events)!=1:return None
    link=n.scope(seq,events[0])
    if link is None:return None
    parent,_=link
    top=[x for x in seq if x["outer"]==parent["outer"] and x["index"]==-1 and x["ix"].get("programId")==FLASH]
    if len(top)!=1:return None
    top=top[0];acc=top["ix"].get("accounts") or [];data=n.decode(top["ix"].get("data"))
    if len(data)!=23:return None
    if role=="MULTIHOP" and len(acc)==46:
        funding,recipients=acc[41],[acc[2],acc[42]]
        if acc[42]!="DvDB3pq5H2FS4KZSnj7QbPLNYdSzM4DqypHrYyvT6CRs":return None
        if data[-5:]!=bytes.fromhex("0236003c3c") or data[0]!=0:return None
    elif role=="DIRECT" and len(acc)==32:
        funding,recipients=acc[27],[acc[2],acc[28],acc[29],acc[30]]
    else:return None
    if len({funding,*recipients})!=len(recipients)+1:return None
    user=w["fields"].get("user")
    funding_moves=[v for v in L["moves"] if v["kind"]=="transfer" and v["source"]==user and v["destination"]==funding and v["position"][0]==top["outer"] and tuple(v["position"])>m.position(parent)]
    if len(funding_moves)!=1:return None
    v=funding_moves[0];amount=v["amount"]
    keys=m.keys_for(tx);meta=tx["meta"];idx=keys.index(funding)
    allocations={k:res.get(k,0) for k in recipients}
    checks={"exactResidualAccountSet":set(res)=={funding,*recipients},"fundingResidualOpposesExplicitTransfer":res.get(funding)==-amount,
            "positiveRecipientResiduals":all(x>0 for x in allocations.values()),"allocationSum":sum(allocations.values())==amount,
            "fundingAccountEndpointUnchanged":meta["preBalances"][idx]==meta["postBalances"][idx],
            "scopedAMMInvocation":parent["outer"]==top["outer"]}
    return {"program":FLASH,"outerIndex":top["outer"],"outerDataHex":data.hex(),"accountCount":len(acc),"fundingAccount":funding,
            "fundingPosition":v["position"],"observedFundingLamports":amount,"observedRecipientResidualCredits":allocations,
            "checks":checks,"observedDistributionPattern":all(checks.values()),"instructionLevelDistributionVerified":False,
            "distributionRuleVerified":False,"replayedDistributionTransfers":[]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--native-dir",type=Path,required=True);p.add_argument("--qualified",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    source=HERE/"rust7cd-lamport-ledger.py"
    if source.read_bytes()!=subprocess.check_output(["git","show",PARENT+":scripts/"+source.name],cwd=HERE.parent) or h.digest(source.read_bytes())!=EXPECTED_REPORT_HASH:raise ValueError("frozen ledger changed")
    manifest=q.plan(args)
    if manifest!=h.read_json(args.native_dir/"manifest.json"):raise ValueError("manifest mismatch")
    prior=h.read_json(args.prior)
    if prior.get("phase")!=m.PHASE or prior.get("auditSha256")!=EXPECTED_REPORT_HASH or prior.get("membershipSha256")!=manifest["membershipSha256"] or prior.get("qualifiedSha256")!=manifest["qualifiedSha256"]:
        raise ValueError("wrong prior ledger")
    previous={x["signature"]:x for x in prior["results"]}
    if len(previous)!=36 or set(previous)!={x["witness"]["signature"] for x in manifest["selected"]}:raise ValueError("prior witness set changed")
    rows=[];rent_evidence=[]
    for entry in manifest["selected"]:
        w=entry["witness"];sig=w["signature"];cached=rpc.cache_read(args.native_dir/"transactions"/(sig+".json"),sig,w["slot"])
        if cached is None:raise ValueError("cached transaction unavailable")
        tx=cached["transaction"];L=m.ledger(tx);old=previous[sig]
        if h.stable(L)!=h.stable(old["ledger"]):raise ValueError("prior ledger reproduction failed")
        rent_evidence.extend({"signature":sig,"slot":w["slot"],**x} for x in L["rentWitnesses"])
        rows.append((entry,tx,L,old))
    rent_values={x["lamports"] for x in rent_evidence};results=[];counts=collections.Counter()
    for entry,tx,L,old in rows:
        w=entry["witness"];role=entry["role"];sig=w["signature"];counts[role+":total"]+=1
        extra=close_candidates(tx,w,L);R=replay(tx,L,extra)
        # advanceNonce changes nonce state, not account lamports. Only this exact parsed type is added.
        other_unknown=[x for x in L["unknownSystemOrTokenOperations"] if not (x["program"]==m.SYSTEM and x["type"]=="advanceNonce")]
        nonce_count=len(L["unknownSystemOrTokenOperations"])-len(other_unknown)
        exact=R["endpointExact"] and not other_unknown and not L["issues"] and not L["mintConflicts"]
        F=flash_observation(tx,w,L,role)
        life=old["lifecycle"];updated=None;conditional=None
        if life is not None:
            L2=L|{"moves":R["moves"],"endpointResiduals":R["endpointResiduals"],"knownOperationReplayExact":exact}
            updated=m.lifecycle(tx,life["account"],L2,life["scopedSwapDebit"])
            if not updated["checks"]["rentWitnessAvailable"] and len(rent_values)==1:
                # Explicit sensitivity result only. Cross-transaction rent is
                # not an independently witnessed rent value for this account.
                ref=next(iter(rent_values))
                conditional=m.lifecycle(tx,life["account"],L2|{"rentWitnesses":[{"lamports":ref}]},life["scopedSwapDebit"])
                conditional["rentSource"]="OTHER_WITNESSES_CONDITIONAL_NOT_SAME_TRANSACTION"
            counts[role+":ephemeralLifecycleCandidatePassed"]+=int(updated["passed"])
        counts[role+":orderedReplayCandidateExact"]+=int(exact)
        counts[role+":accumulatorClosureCandidates"]+=len(extra)
        counts[role+":observedOuterDistributionPatterns"]+=int(F is not None and F["observedDistributionPattern"])
        counts[role+":advanceNonceClassified"]+=nonce_count
        if role=="DIRECT":counts["DIRECT:accountReconciliationCandidate"]+=int((life is None or updated["passed"]) and exact)
        results.append({"signature":sig,"role":role,"closureCandidates":extra,"orderedReplayCandidateExact":exact,
                        "remainingResiduals":R["endpointResiduals"],"replayIssues":R["issues"],"remainingUnknown":other_unknown,
                        "observedOuterDistribution":F,"lifecycle":updated,"conditionalRentLifecycle":conditional})
    out={"phase":PHASE,"membershipSha256":manifest["membershipSha256"],"qualifiedSha256":manifest["qualifiedSha256"],
         "priorSha256":h.digest(args.prior.read_bytes()),"counts":dict(counts),"rentWitnessValues":sorted(rent_values),"rentWitnessCount":len(rent_evidence),
         "rentWitnessDistinctTransactions":len({x["signature"] for x in rent_evidence}),"results":results,
         "nativeDirectVerified":False,"nativeMultiHopVerified":False,"holdoutVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,
         "limitations":["Accumulator closure candidate inferred from exact discriminator, funding, allocation, assignment, claim and endpoint evidence; not an independent deployed-code replay.",
          "Outer FLASH distributions are observed endpoint allocations, not inferred instruction-level movements. Residuals remain in ledger.",
          "Cross-transaction rent checks are conditional, not same-account historical rent proof. Fee roles and complete multi-hop route remain unverified."]}
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,out)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"report":str(args.output),"details":[{"signature":x["signature"],"role":x["role"],
      "closureCandidates":x["closureCandidates"],"orderedReplayCandidateExact":x["orderedReplayCandidateExact"],"remainingResiduals":x["remainingResiduals"],
      "outerDistribution":x["observedOuterDistribution"],"lifecycleFailedChecks":[k for k,v in x["lifecycle"]["checks"].items() if not v] if x["lifecycle"] else [],
      "conditionalRentFailedChecks":[k for k,v in x["conditionalRentLifecycle"]["checks"].items() if not v] if x["conditionalRentLifecycle"] else []}
      for x in results if not x["orderedReplayCandidateExact"] or x["closureCandidates"] or x["lifecycle"] and not x["lifecycle"]["passed"]]},indent=2))
    return 0

if __name__=="__main__":raise SystemExit(main())
