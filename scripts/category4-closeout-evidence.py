#!/usr/bin/env python3
"""Consolidated offline diagnosis of six gates in the first final run.
Reads preserved cohort, raw native settlement results and projection only.
Never rewrites a prior report, runs RPC, signs or submits a transaction.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
c=load("curve","category4-independent-curve.py")
e=c.e;m=e.m;h=e.h;s=e.s;native=e.q.native
SOURCE="75bb2440bbee845fcbac44537c9a48a124eb91fc"
def read(path):return json.loads(path.read_text())
def curve_inventory(db,plan):
    lo,hi,slot=plan["afterExclusive"],plan["throughInclusive"],plan["minimumExclusiveSlot"]
    counts=collections.Counter();groups=collections.Counter();samples={}
    rows=db.execute("""SELECT t.key,e.signature,t.slot,t.receipt_id,e.body,t.mint,t.pair,t.quote_symbol,t.side
        FROM trade t JOIN event e ON t.key=e.key WHERE t.receipt_id>? AND t.receipt_id<=? AND t.slot>?
        AND t.price_kind='CURVE_RESERVE_MARK' AND t.quote_symbol IN ('SOL','USDC')
        ORDER BY t.receipt_id DESC,t.ordinal DESC,t.key LIMIT 200001""",(lo,hi,slot))
    for i,(key,sig,sl,rid,body,mint,pair,quote,side) in enumerate(rows):
        if i>=200000:raise ValueError("curve inventory bound")
        b=json.loads(body);f=b["fields"];q=m.SOL if quote=="SOL" else m.USDC
        groups[(quote,side,str(f.get("ix_name")),str(f.get("mayhem_mode")),str(b.get("schemaBlob")))]+=1
        flags=[]
        if side!="buy":flags.append("NOT_BUY")
        if len(e.n.decode(sig))!=64:flags.append("SIGNATURE")
        if f.get("mayhem_mode") is not False:flags.append("MAYHEM_OR_UNKNOWN")
        if f.get("ix_name") not in ("buy_v3","buy_exact_quote_in_v3"):flags.append("NOT_V3_BUY")
        for name in ("quote_transfer_fee","block0_fee"):
            if f.get(name)!="0":flags.append(name+":"+str(f.get(name)))
        if f.get("fee_recipient")!=c.ZERO:flags.append("NOT_RETAINED")
        if f.get("mint")!=mint or f.get("quote_mint") not in ((c.ZERO,m.SOL) if q==m.SOL else (m.USDC,)):flags.append("MINT_IDENTITY")
        if m.pda(m.PUMP,b"bonding-curve",e.n.decode(mint))!=pair:flags.append("CURVE_PDA")
        if b.get("admission",{}).get("retrospectiveRepair"):flags.append("RETROSPECTIVE")
        try:
            f2=c.forensic.decode_trade(bytes.fromhex(b["payload"]))
            if f2!=f:
                flags.append("FIELD_REPRESENTATION_MISMATCH")
                diffs={k:[f.get(k),f2.get(k)] for k in sorted(set(f)|set(f2)) if f.get(k)!=f2.get(k)}
                samples.setdefault("FIELD_REPRESENTATION_MISMATCH",{"key":key,"fields":diffs})
        except (ValueError,TypeError,KeyError,IndexError,UnicodeError) as exc:
            flags.append("PAYLOAD_DECODE_FAILED")
            samples.setdefault("PAYLOAD_DECODE_FAILED",{"key":key,"reason":str(exc)[:200]})
        counts["rows"]+=1
        if flags:counts.update(flags);counts["first:"+flags[0]]+=1
        else:counts["ELIGIBLE_BEFORE_DEDUP"]+=1
    return {"counts":dict(counts),"cohorts":[{"quote":k[0],"side":k[1],"instruction":k[2],"mayhem":k[3],"schemaBlob":k[4],"rows":v} for k,v in groups.most_common(40)],"samples":samples}
def settlement_inventory(root,report):
    by={(z["signature"],z["slot"]):z for z in report["nativeRecovery"]["settlements"]}
    events=collections.Counter();layout=collections.Counter();scope=collections.Counter();examples={};pools=collections.Counter()
    for (sig,slot),z in by.items():
        result=z["settlement"]
        for x in result.get("events",[]):
            name=x.get("event","UNKNOWN")
            k=(name,x.get("instruction"),x["status"],result["status"],x.get("poolVaultAddressBound"),x.get("lpInstructionExact"),x.get("argumentsAndRoleExact"),x.get("scopedTransfersExact"),result.get("archivePayloadMultiplicityExact"),x.get("opaqueTailHex"),x.get("fields",{}).get("bucket"))
            scope[k]+=1
            examples.setdefault(k,{"signature":sig,"slot":slot,"fields":x.get("fields"),"accounts":x.get("accounts"),"endpoints":result.get("tokenEndpoints"),"knownAmmInstructionsOnly":z.get("knownAmmInstructionsOnly")})
    with (root/"holdout.jsonl").open() as f:
        for line in f:
            z=json.loads(line)
            if z["type"] not in ("LP_EVENTS","FEE_EVENTS"):continue
            for x in z["report"]["events"]:
                events[(z["type"],x["name"],bool(x["fields"].get("pool")))]+=1
            for x in z["report"].get("unknown",[]):
                raw=bytes.fromhex(x["payload"]);parsed=native.prefix(raw)
                name=parsed[0] if parsed else native.SCHEMAS.get(raw[:8],("UNKNOWN",))[0]
                result=by.get((z.get("signature"),int(z["slot"])),{}).get("settlement",{})
                k=(z["type"],name,len(raw),parsed[2].hex() if parsed else None,x["reason"],result.get("status"))
                layout[k]+=1
    fields=("event","instruction","eventStatus","transactionStatus","vaultBound","lpInstructionExact","argumentsAndRoleExact","scopedTransfersExact","archiveMultiplicityExact","opaqueTailHex","bucket")
    return {"archiveEventOccurrences":[{"type":k[0],"name":k[1],"hasPool":k[2],"count":v} for k,v in events.most_common()],
        "rejectedLayouts":[dict(zip(("type","event","length","opaqueTailHex","reason","nativeStatus"),k))|{"count":v} for k,v in layout.most_common()],
        "settlementGroups":[dict(zip(fields,k))|{"count":v,"example":examples[k]} for k,v in scope.most_common()]}
def amm_inventory(root):
    q=read(root/"amm/report.json");out=[]
    for x in q["results"]:
        roles=x.get("template",{}).get("roles",{})
        keys=list(roles.values())+([m.FEE] if roles and m.FEE not in roles.values() else [])
        for z in x["cases"]:
            by=dict(zip(keys,z.get("rawPreAccounts",{}).get("value",[])))
            sim=z.get("rawSimulation",{});pre=z.get("preSlot")
            programs={}
            for label,key in (("amm",m.AMM),("fee",m.FEE)):
                if by.get(key):
                    programs[label]=m.program(by[key])
            special={}
            if by.get(roles.get("pool")):
                f=m.config(by[roles["pool"]],"Pool",m.AMM)["fields"]
                special={k:f[k] for k in ("is_mayhem_mode","is_cashback_coin","is_holder_reward","can_edit_creator_fee","creator_fee_bps")}
            neg=z.get("rawNegativeSimulation") or {}
            out.append({"pool":x["witness"]["pool"],"quoteMint":x["witness"]["quoteMint"],"size":z["sizeTokens"],"status":z["status"],"reason":z.get("reason"),
                "preSlot":pre,"simSlot":sim.get("context",{}).get("slot"),"negativeSlot":neg.get("context",{}).get("slot"),"negativeError":neg.get("value",{}).get("err"),
                "checks":z.get("checks"),"programAccounts":programs,"programDataResult":z.get("programData"),"poolFlags":special})
    return {"rpcRequests":q["rpcRequests"],"cases":out}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--final",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("new safe output required")
    old=read(args.final/"final-summary.json");q=read(args.final/"reserve-cohort/report.json")
    if old["sourceCommit"]!=SOURCE or q["phase"]!="RUST.4-FULL-C.2":raise ValueError("unexpected source report")
    plan=read(args.final/"quote-cohort/plan.json")
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,q["plan"]["throughInclusive"])!=q["plan"]["checkpointHash"] or h.checkpoint(db,plan["afterExclusive"])!=plan["afterHash"]:raise ValueError("archive anchor changed")
        curves=curve_inventory(db,plan)
    result={"phase":"RUST.4-FULL-C.6-EVIDENCE","sourceFinalCommit":SOURCE,"originalFinalSummarySha256":hashlib.sha256((args.final/"final-summary.json").read_bytes()).hexdigest(),
        "curveInventory":curves,"ammInventory":amm_inventory(args.final),"reserveInventory":settlement_inventory(args.final/"reserve-cohort",q),
        "rpcRequests":0,"coverageComplete":False,"executionReady":False,
        "limitations":["ProgramData raw responses and original network recipient ownership were not saved; identity failures cannot be diagnosed more specifically offline.",
            "No acceptance change or retrospective promotion. Original reports remain immutable."]}
    h.write_json(args.output,result)
    print(json.dumps(result,indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
