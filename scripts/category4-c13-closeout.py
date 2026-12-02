#!/usr/bin/env python3
"""C.13 native LP account audit and zero-output boundary. Preserve all prior gates."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import time
import struct
from category4_c13_accounts import token_identity
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
e=load("amm","category4-independent-economics-v4.py")
c=load("curve","category4-independent-curve-v5.py")
q=e.q;h=q.h;s=e.s;l=e.l;m=e.m;r=l.r;native=q.native;n=native.n
def account_ledger(seq,balances,key):
    if balances is None or any(key not in b for b in balances):return {"status":"ENDPOINT_UNAVAILABLE"}
    pre,post=(b[key] for b in balances)
    if pre[:3]!=post[:3] or pre[2] not in n.TOKEN_PROGRAMS:return {"status":"IDENTITY_CHANGED"}
    total=0;ops=[];unsupported=[]
    for x in seq:
        ix=x["ix"]
        if ix.get("programId") not in n.TOKEN_PROGRAMS:continue
        parsed=ix.get("parsed")
        if not isinstance(parsed,dict):
            if key in (ix.get("accounts") or []):unsupported.append("UNPARSED")
            continue
        info=parsed.get("info",{})
        if not isinstance(info,dict):unsupported.append("MALFORMED");continue
        if key not in info.values():continue
        kind=parsed.get("type")
        sign=0
        if kind in ("transfer","transferChecked") and info.get("feeAmount") is None:
            sign=int(info.get("destination")==key)-int(info.get("source")==key)
            if not sign or info.get("mint",pre[0])!=pre[0]:unsupported.append(str(kind));continue
        elif kind in ("mintTo","mintToChecked","burn","burnChecked") and info.get("account")==key and info.get("mint")==pre[0]:
            sign=1 if kind.startswith("mint") else -1
        else:unsupported.append(str(kind));continue
        value=info.get("amount",info.get("tokenAmount",{}).get("amount"))
        if not isinstance(value,str) or not value.isascii() or not value.isdecimal() or len(value)>20 or int(value)>=2**64:
            unsupported.append("INVALID_AMOUNT");continue
        if ix.get("programId")!=pre[2]:unsupported.append("PROGRAM_MISMATCH");continue
        amount=sign*int(value);total+=amount
        ops.append({"type":kind,"delta":amount,"outer":x["outer"],"inner":x["index"]})
    delta=post[3]-pre[3]
    return {"status":"EXACT" if not unsupported and delta==total else "UNRECONCILED","mint":pre[0],"owner":pre[1],"tokenProgram":pre[2],"pre":pre[3],"post":post[3],"observedDelta":delta,"instructionDelta":total,"residual":delta-total,"unsupported":unsupported,"operations":ops}
def load_native(root,report,directory):
    targets={x["signature"]:x for x in report["nativeRecovery"]["settlements"] if any(z.get("event") in native.LP for z in x["settlement"]["events"])}
    found=collections.defaultdict(list);plan=report["plan"]
    with h.readonly(directory) as db:
        if h.checkpoint(db,plan["throughInclusive"])!=plan["checkpointHash"]:raise ValueError("reserve checkpoint changed")
        for batch in sorted((root/"native").glob("batch-*")):
            path=batch/"archive-transactions.jsonl"
            for line in path.open():
                z=json.loads(line)
                if z.get("type")!="TRANSACTION" or z.get("signature") not in targets:continue
                rid=z["receiptId"]
                if not plan["afterExclusive"]<rid<=plan["throughInclusive"] or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("native archive provenance")
                found[z["signature"]].append(z["transaction"])
            for sig,t in targets.items():
                saved=q.ev.rpc.cache_read(batch/"transactions"/(sig+".json"),sig,t["slot"])
                if saved:found[sig].append(saved["transaction"])
    out=[]
    for sig,t in targets.items():
        txs=[tx for tx in found[sig] if q.ev.rpc.identity(tx,sig,t["slot"]) and q.ev.writable_accounts(tx)==set(t["writable"])]
        if not txs or any(tx["transaction"]!=txs[0]["transaction"] or tx["meta"]!=txs[0]["meta"] for tx in txs):
            out.append({"signature":sig,"status":"NATIVE_EVIDENCE_UNAVAILABLE_OR_CONFLICTING"});continue
        tx=txs[0];seq=n.flatten(tx);bal=native.token_balances(tx)
        if seq is None:out.append({"signature":sig,"status":"INSTRUCTIONS_UNAVAILABLE"});continue
        for z in t["settlement"]["events"]:
            if z.get("event") not in native.LP:continue
            acc=z.get("accounts",[])
            if len(acc)!=15:out.append({"signature":sig,"event":z["event"],"status":"ROLE_LAYOUT_UNAVAILABLE"});continue
            matches=[i for i,w in enumerate(seq) if [w["outer"],w["index"]]==z["eventPosition"] and w["payload"]==n.CPI+bytes.fromhex(z["payload"])]
            if len(matches)!=1:raise ValueError("saved LP occurrence not reproduced")
            candidate=native.inspect(seq,matches[0],{},correct_lp_layout=True)
            if candidate.get("accounts")!=acc or candidate.get("fields")!=z["fields"]:raise ValueError("saved LP fields not reproduced")
            accounts={key:account_ledger(seq,bal,key) for key in acc[6:11]}
            vaults={}
            for mint_i,vault_i in ((3,9),(4,10)):
                k=acc[vault_i];p=accounts[k];program=p.get("tokenProgram")
                vaults[k]=bool(program in n.TOKEN_PROGRAMS and token_identity(tx,k,acc[mint_i],acc[0],program) and l.ata(acc[0],program,acc[mint_i])==k)
            canonical=m.canonical_pool(acc[3],acc[4])==acc[0]
            known=canonical and all(vaults.values()) and all(v["status"]=="EXACT" for v in accounts.values()) and t["settlement"]["archivePayloadMultiplicityExact"] and all(candidate.get(k) is True for k in ("argumentsAndRoleExact","lpInstructionExact","scopedTransfersExact"))
            out.append({"signature":sig,"event":z["event"],"pool":acc[0],"status":"KNOWN_FLOW_EXACT" if known else "UNRESOLVED","canonicalPool":canonical,"nativeVaultIdentity":vaults,"opaqueTail":z.get("opaqueTailHex"),"layoutFullyDecoded":z["layoutFullyDecoded"],"accounts":accounts})
    return out
def boundary(t,pre,setup,size):
    p=pre[2]["accounts"];f=p["pool"]["fields"];quote=t["roles"]["quote_mint"];st=r.start_state(pre)
    amount=size*10**p["baseMint"]["decimals"];supply=int(p["baseMint"]["supplyRaw"])
    tiers=p["feeConfig"]["fields"]["fee_tiers" if quote==m.SOL else "stable_fee_tiers"]
    bps=p["globalConfig"]["fields"]["buyback_basis_points"]
    if not 0<amount<=st["base"]//10000:raise ValueError("size bound")
    first=s.economics(st["base"],st["quote"],st["offset"],supply,tiers,amount,True,f["coin_creator"])
    if first is None or first["payment"]>(10_000_000 if quote==m.SOL else 1_000_000):raise ValueError("buy unavailable")
    fund=max(0,first["payment"]-st["userQuote"])
    k=t["roles"]
    if fund:
        if quote!=m.SOL:raise ValueError("USDC inventory unavailable")
        setup=setup+[{"program":s.SYSTEM,"accounts":[k["user"],k["user_quote_token_account"]],"data":struct.pack("<IQ",2,fund).hex(),"kind":"wrapFunding"},{"program":m.LEGACY,"accounts":[k["user_quote_token_account"]],"data":"11","kind":"syncNative"}]
        st["userQuote"]+=fund
    buy=r.advance(st,amount,True,supply,tiers,f["coin_creator"],bps)
    v=buy["post"];y=v["quote"]+v["offset"];gross=y*amount//(v["base"]+amount)
    rates=s.g.tier(tiers,y*supply//v["base"])["fees"]
    fees=[(gross*rates[x]+9999)//10000 for x in s.g.RATE_KEYS]
    if f["coin_creator"]==s.ZERO:fees[2]=0
    payment=gross-sum(fees)
    out={"gross":gross,"fees":fees,"payment":payment,"amount":amount,"buy":buy,"wrapFunding":fund}
    if gross<=0 or payment!=0 or gross>v["quote"]-v["protocol"]-v["creator"]:return out,None,None
    # One raw quote unit is an explicit minimum-output rejection test,
    # never a fabricated positive quote or an executable recommendation.
    wire,ix=l.message(t,setup,{"steps":[buy,{"prediction":{"baseAmount":amount,"payment":1}}]})
    return out,wire,ix
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--source",type=Path,required=True);p.add_argument("--prior",type=Path,required=True);p.add_argument("--root",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    rp=args.source/"reserve/report.json";report=h.read_json(rp)
    if (report["plan"]["afterExclusive"],report["plan"]["throughInclusive"])!=(16279463,16779463):raise ValueError("unexpected reserve cohort")
    am=h.read_json(args.prior/"amm/report.json");cu=h.read_json(args.prior/"curve/report.json")
    for name,rep in (("amm",am),("curve",cu)):
        if rep["manifestSha256"]!=h.digest((args.prior/name/"manifest.json").read_bytes()):raise ValueError("prior manifest mismatch")
    args.root.mkdir(parents=True,exist_ok=False)
    lp=load_native(args.source/"reserve",report,args.directory)
    curves=[]
    for entry in cu["results"]:
        if entry["status"]!="TEMPLATE_UNAVAILABLE":continue
        k=c.template(entry["rawTemplateTransaction"],entry["witness"])
        curves.append({"mint":entry["witness"]["mint"],"templateVerified":k is not None,"simulationRoles":k})
    cases=[(entry,z) for entry in am["results"] for z in entry["cases"] if z.get("reason")=="conditional amount unavailable"]
    if len(cases)!=1:raise ValueError("expected original single AMM boundary")
    entry,z=cases[0];t=entry["template"];w=entry["witness"];keys=list(t["roles"].values())
    if m.FEE not in keys:keys.append(m.FEE)
    pre,setup,_=l.capture(t,z["rawPreAccounts"],keys,w["slot"])
    historical,_,_=boundary(t,pre,setup,z["sizeTokens"])
    if historical["payment"]!=0:raise ValueError("original zero payment not reproduced")
    attempts=[];requests=0;stop=None
    if args.execute:
        secret=e.a.rpc.rpc.env_key(args.env)
        for i in range(3):
            requests+=1;status,raw=m.rpc(secret,keys,w["slot"],requests);item={"captureStatus":status};attempts.append(item)
            if status in s.STOP:stop=status
            if status!="SUCCESS":break
            item["rawCapture"]=raw
            try:
                pre,setup,_=l.capture(t,raw,keys,w["slot"]);econ,wire,ix=boundary(t,pre,setup,z["sizeTokens"])
            except (ValueError,TypeError,KeyError,OverflowError,AttributeError) as err:item["reason"]=str(err);break
            item.update(economics=econ,preSlot=pre[0])
            if wire is None:item["status"]="CURRENT_BOUNDARY_NOT_ZERO_OR_UNSUPPORTED";break
            requests+=1;status,sim=s.simulate(secret,wire,[],pre[0],requests);item["simulationStatus"]=status;item["rawSimulation"]=sim
            if status in s.STOP:stop=status
            if status!="SUCCESS":break
            slot=sim.get("context",{}).get("slot");err=sim.get("value",{}).get("err")
            logs=sim.get("value",{}).get("logs") or []
            item.update(simulationSlot=slot,error=err)
            codes={6002:"ZeroQuoteAmount",6004:"ExceededSlippage"}
            matches=[code for code,name in codes.items() if err=={"InstructionError":[len(ix)-1,{"Custom":code}]} and any("Error Code: "+name in line for line in logs if isinstance(line,str))]
            item["nativeRejectionExact"]=slot==pre[0] and bool(matches)
            if slot==pre[0]:break
            time.sleep(2)
    out={"phase":"RUST.4-FULL-C.13","reserveReportSha256":h.digest(rp.read_bytes()),"lpKnownFlowCounts":dict(collections.Counter(x.get("event") for x in lp if x["status"]=="KNOWN_FLOW_EXACT")),"lpRows":lp,"curveTemplates":curves,
         "historicalZeroPayment":historical,"boundaryAttempts":attempts,"nativeBoundaryRejectionExact":any(x.get("nativeRejectionExact") for x in attempts),"rpcRequests":requests,"rpcStopped":stop,
         "originalQualificationChanged":False,"bothSupportedLpFlows":report["checks"]["bothSupportedLpFlows"],"executionReady":False,"coverageComplete":False,
         "limitations":["Native whole-transaction token ledger, not historical pool state or full LP supply/layout proof. Unsupported token lifecycle operations remain unresolved.","Historical zero output is a model reproduction; native test uses a new bank with the same fixed candidate and size. No signed transaction or submission.","Curve user non-ATA requires both native balance identity records; pool ATAs remain strict. Original fourth-curve coverage requirement unchanged."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("lpRows","boundaryAttempts")}|{"lpStatusCounts":dict(collections.Counter(x["status"] for x in lp)),"lpAccountStatusCounts":dict(collections.Counter(a["status"] for x in lp for a in x.get("accounts",{}).values())),"boundaryAttempts":[{k:v for k,v in x.items() if k not in ("rawCapture","rawSimulation")} for x in attempts],"report":str(args.root/"report.json")},indent=2))
if __name__=="__main__":main()
