#!/usr/bin/env python3
"""RUST.7CD-R1.3R: versioned multi-hop hypothesis and disjoint event regression.
Read-only; no RPC, production changes, or claims of native multi-hop equivalence.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
PARENT="d86b5ed83f0a0868ed8bc191886906063b414368"
PHASE="RUST.7CD-R1.3R"
spec=importlib.util.spec_from_file_location("holdout",HERE/"rust7cd-holdout.py")
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
a=h.a;d=h.d
EXPECTED_MEMBERSHIP="55d35fd91d1a619004113bc5560781603f1428c6a7cffb23a12f8b7a266eadd9"
EXPECTED_EXCEPTIONS={
 "187f4a201166f75f9e299b2d2ef6236f495f35a76323817b50498d2b63a1baec",
 "ba01814ee5690b14708c2c14fa7f247945c0e4fa1c5955748b82640030312ce0"}
WINDOW=300000
LIMIT=200000

def freeze():
    f=h.freeze()
    old=(HERE/"rust7cd-holdout.py").read_bytes()
    if old!=subprocess.check_output(["git","show",PARENT+":scripts/rust7cd-holdout.py"],cwd=HERE.parent):
        raise ValueError("R1.3 holdout helper changed")
    candidate=h.digest(Path(__file__).read_bytes())
    return {"parent":PARENT,"base":f,"candidateScriptSha256":candidate,
            "modelSha256":h.digest(h.stable({"base":f["modelSha256"],"candidate":candidate}))}

def calculate(f,r,b,q,side):
    if side!="buy" or f.get("ix_name")!="multi_hop_swap":
        return h.model.calculate(f,r,b,q,side)
    rates=h.model.model_rates(f)
    z=h.model.m.split(q,rates)
    if z is None:return None
    _,fees,_=z
    # One fixed candidate for every multi-hop row. Never select by residual.
    net=q-sum(fees)
    if not a.bounded(net) or net<=1:return None
    out=h.model.m.base(r,net)
    if out is None:return None
    return {"kind":"EXACT_INPUT","base":out,"gross":net,"fees":fees,"payment":net+sum(fees),
            "budget":q,"target":b,"prediction":out}

def evaluate(w,fn):
    f=w["fields"];r=w["reserveState"]
    v=fn(f,tuple(map(int,r)),int(w["baseRaw"]),int(w["eventQuoteRaw"]),w["side"]) if r is not None else None
    target=d.raw(f,"user_quote_amount_in") if w["kind"]=="EXACT_INPUT" else int(w["eventQuoteRaw"])
    checks={"modelAvailable":v is not None,"amountExact":v is not None and v["target"] is not None and v["prediction"]==v["target"],
            "fourFeesExact":v is not None and v["fees"]==h.model.observed_fields(f),
            "netOrGrossExact":v is not None and v["gross"]==target}
    return v,checks

def rows(db,s):
    if h.checkpoint(db,s["projectionCursor"])!=s["checkpointHash"] or db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<s["projectionCursor"]:
        raise ValueError("snapshot mismatch")
    if db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]<s["canonicalRowid"]:
        raise ValueError("row watermark unavailable")
    query="""SELECT t.key,e.signature,t.slot,t.receipt_id,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.chain_at,t.received,t.rowid,e.body
      FROM trade t JOIN event e ON t.key=e.key WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
      ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT ?"""
    for i,row in enumerate(db.execute(query,(a.AMM,s["asOfMs"]-WINDOW,s["asOfMs"],s["asOfMs"],s["canonicalRowid"],s["projectionCursor"],LIMIT+1))):
        if i>=LIMIT:raise ValueError("row budget exceeded")
        key,sig,slot,receipt,mint,pair,quote,side,b,q,chain,received,rid,body=row
        if side not in ("buy","sell") or len(h.native.decode(sig))!=64:raise ValueError("invalid canonical row")
        e=json.loads(body);f=e["fields"];st=a.state(f,a.AMM,side,int(b),int(q))
        kind="EXACT_INPUT" if side=="buy" and f.get("ix_name") in h.model.m.EXACT else "STANDARD_BUY" if side=="buy" else "SELL"
        yield rid,{"eventKey":key,"signature":sig,"slot":slot,"receiptId":receipt,"mint":mint,"pair":pair,"quoteSymbol":quote,"side":side,
           "baseRaw":b,"eventQuoteRaw":q,"chainAtMs":chain,"receivedAtMs":received,"kind":kind,
           "nativeEventPayload":e.get("payload"),"fields":f,"reserveState":list(map(str,st[0])) if st else None}

def scan(db,s,prior=None,excluded=(),maxslot=-1,development_pairs=(),development_users=()):
    counts=collections.Counter();groups=collections.defaultdict(collections.Counter)
    membership=hashlib.sha256();sigs=set();max_slot=-1;failures=[];repairs=[];regressions=[];old_failures=[]
    binding=[];binding_pairs=set();binding_users=set();observations=[];excluded_count=0
    for rid,w in rows(db,s):
        if prior is not None and (w["signature"] in excluded or w["slot"]<=maxslot or rid<=prior["canonicalRowid"] or w["receiptId"]<=prior["projectionCursor"]):
            excluded_count+=1;continue
        membership.update(h.stable(w)+b"\n")
        sigs.add(w["signature"]);max_slot=max(max_slot,w["slot"])
        observations.append(w)
        ov,oc=evaluate(w,h.model.calculate);nv,nc=evaluate(w,calculate)
        old_ok=all(oc.values());new_ok=all(nc.values())
        f=w["fields"];ix=f.get("ix_name") or "UNSPECIFIED"
        g=groups[(w["kind"],ix,w["quoteSymbol"],h.cohort(w)[2],h.cohort(w)[3])]
        for c in (counts,g):
            c["total"]+=1;c["oldPassed"]+=int(old_ok);c["candidatePassed"]+=int(new_ok)
            c["repaired"]+=int(not old_ok and new_ok);c["regressed"]+=int(old_ok and not new_ok)
            for k,v in nc.items():c[k+":passed"]+=int(v)
        counts[w["kind"]+":total"]+=1;counts[w["kind"]+":passed"]+=int(new_ok)
        if not old_ok:old_failures.append(w["eventKey"])
        if not new_ok:failures.append({"witness":w,"checks":nc,"prediction":nv})
        if old_ok and not new_ok:regressions.append(w["eventKey"])
        if not old_ok and new_ok:repairs.append(w["eventKey"])
        if w["kind"]=="EXACT_INPUT":
            split=h.model.m.split(int(w["eventQuoteRaw"]),h.model.model_rates(f))
            if split is not None and int(w["eventQuoteRaw"])-sum(split[1])>split[2]:
                counts["capBinding:"+ix]+=1
                if ix=="multi_hop_swap":
                    binding.append(w);binding_pairs.add(w["pair"])
                    if f.get("user"):binding_users.add(f["user"])
    cov=h.coverage(observations)
    selected=h.sample(observations)
    checks={"minimumPopulation":counts["total"]>=1000,"minimumEachTradeKind":all(counts[k+":total"]>=30 for k in ("EXACT_INPUT","STANDARD_BUY","SELL")),
        "allCandidateRowsExact":counts["total"]>0 and counts["total"]==counts["candidatePassed"],
        "noRegressions":not regressions}
    summary={"snapshot":s,"counts":dict(counts),"checks":checks,"passed":all(checks.values()),"membershipSha256":membership.hexdigest(),
        "excludedRows":excluded_count,"distinctSignatures":len(sigs),"maxSlot":max_slot,
        "oldFailures":old_failures,"repairs":repairs,"regressions":regressions,"exceptionCount":len(failures),"exceptions":failures,
        "cohorts":[{"cohort":list(k),"counts":dict(v)} for k,v in sorted(groups.items())],
        "populationCoverage":cov,"populationCoveragePassed":h.covered(cov),
        "multiHopCapBindingCount":len(binding),"multiHopCapBindingDistinctPools":len(binding_pairs),
        "multiHopCapBindingDistinctUsers":len(binding_users),"multiHopCapBindingNewPools":len(binding_pairs-set(development_pairs)),
        "multiHopCapBindingNewUsers":len(binding_users-set(development_users)),
        "multiHopCapBindingWitnesses":binding,
        "directNativeSample":selected,"directNativeSampleCoverage":h.coverage(selected)}
    return summary,sigs,max_slot,binding_pairs,binding_users

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--research",type=Path,required=True)
    p.add_argument("--regression",type=Path,required=True)
    p.add_argument("--failed-holdout",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--fresh",action="store_true",help="also freeze one later untouched five-minute window")
    args=p.parse_args()
    if args.output.exists() or args.output.is_symlink() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    frozen=freeze()
    failed=h.read_json(args.failed_holdout)
    if failed.get("phase")!="RUST.7CD-R1.3" or failed.get("populationPassed") is not False or failed.get("membershipSha256")!=EXPECTED_MEMBERSHIP or failed.get("freeze")!=frozen["base"]:
        raise ValueError("wrong failed holdout artifact")
    if {x["witness"]["eventKey"] for x in failed["exceptions"]}!=EXPECTED_EXCEPTIONS or failed["exceptionCount"]!=2:
        raise ValueError("wrong failed exception population")
    with h.readonly(args.directory) as db:
        old,orig_sigs,orig_slot=h.baseline(db,args.research,args.regression)
        prior=failed["snapshot"]
        if failed["original"]!=old or prior["startExclusiveMs"]!=prior["asOfMs"]-WINDOW or prior["startExclusiveMs"]<old["asOfMs"]:
            raise ValueError("development boundaries mismatch")
        first,s1,slot1,p1,u1=scan(db,old)
        second,s2,slot2,p2,u2=scan(db,prior,old,s1,slot1)
        gates={"originalPopulation":first["counts"]["total"]==15487 and s1==orig_sigs and slot1==orig_slot and not first["oldFailures"],
            "holdoutPopulation":second["counts"]["total"]==20548 and second["membershipSha256"]==EXPECTED_MEMBERSHIP and not second["excludedRows"] and not s1.intersection(s2),
            "exactInputPopulation":first["counts"].get("EXACT_INPUT:total")==8203 and second["counts"].get("EXACT_INPUT:total")==6591,
            "originalNoRegressions":first["passed"] and not first["repairs"],
            "bothOriginalHoldoutExceptionsRepaired":second["passed"] and set(second["oldFailures"])==set(second["repairs"])==EXPECTED_EXCEPTIONS,
            "all36035RowsExact":first["counts"]["candidatePassed"]+second["counts"]["candidatePassed"]==36035}
        result={"phase":PHASE,"freeze":frozen,"failedHoldoutSha256":h.digest(args.failed_holdout.read_bytes()),
            "developmentChecks":gates,"developmentPassed":all(gates.values()),"original":first,"failedHoldout":second,
            "nativeMultiHopVerified":False,"nativeDirectVerified":False,"holdoutVerified":False,
            "feeScheduleVerified":False,"coverageComplete":False,"executionReady":False}
        if args.fresh and result["developmentPassed"]:
            b=h.bounds(db,prior)
            fresh,_,_,_,_=scan(db,b,prior,s1|s2,max(slot1,slot2),p1|p2,u1|u2)
            # Require discriminatory cases with at least one different pool and user.
            fresh["qualificationChecks"]={"allEventChecks":fresh["passed"],"allCohortsObserved":fresh["populationCoveragePassed"],
                "multiHopDiscriminatoryEvidence":fresh["multiHopCapBindingCount"]>=2 and fresh["multiHopCapBindingNewPools"]>=1 and fresh["multiHopCapBindingNewUsers"]>=1}
            fresh["eventQualificationPassed"]=all(fresh["qualificationChecks"].values())
            result["freshHoldout"]=fresh
        result["limitations"]=["Candidate uses recorded fees/rates and recorded reserve state, not a prospective quote.",
            "Both development populations have informed the candidate; neither is an independent holdout.",
            "A later untouched event population is not native transaction proof or complete market coverage.",
            "Native multi-hop layout/transfer attribution and direct native audit remain separate gates. No RPC or production changes."]
    if freeze()!=frozen:raise ValueError("candidate changed during run")
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,result)
    def compact(x):
        return {k:v for k,v in x.items() if k not in ("cohorts","exceptions","multiHopCapBindingWitnesses","directNativeSample")}
    print(json.dumps(result|{"original":compact(first),"failedHoldout":compact(second)}|({"freshHoldout":compact(result["freshHoldout"])} if "freshHoldout" in result else {}),indent=2))
    return 0 if result["developmentPassed"] and (not args.fresh or result.get("freshHoldout",{}).get("eventQualificationPassed")) else 1

if __name__=="__main__":raise SystemExit(main())
