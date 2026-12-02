#!/usr/bin/env python3
"""C.5R independent base/priority fee and explicit simulated tip transfer."""
import argparse
import base64
import importlib.util
import json
from pathlib import Path
import struct
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("econ",HERE/"category4-independent-economics.py")
e=importlib.util.module_from_spec(spec);spec.loader.exec_module(e)
m=e.m;s=e.s;n=e.n;h=e.h;a=e.a;l=e.l
COMPUTE="ComputeBudget111111111111111111111111111111"
LIMIT=50_000
CASES=((0,0),(100_000,1000),(200_001,2000))
def wire(payer,recipient,price,tip):
    keys=[payer,recipient,COMPUTE,s.SYSTEM]
    if len(set(keys))!=4 or not all(len(n.decode(k))==32 for k in keys):raise ValueError("message keys")
    ins=[(2,[],bytes([2])+struct.pack("<I",LIMIT)),(2,[],bytes([3])+struct.pack("<Q",price)),(3,[0,1],struct.pack("<IQ",2,tip))]
    msg=bytes([1,0,2,4])+b"".join(n.decode(k) for k in keys)+bytes(32)+bytes([len(ins)])
    for i,accounts,data in ins:msg+=bytes([i,len(accounts),*accounts,len(data)])+data
    return base64.b64encode(bytes([1])+bytes(64)+msg).decode()
def priority(price):return (LIMIT*price+999999)//1000000
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--development",type=Path,required=True);p.add_argument("--simulation-source",type=Path,required=True);p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists():p.error("new output required")
    if not args.execute:print(json.dumps({"cases":CASES,"computeLimit":LIMIT,"maxRpcRequests":32}));return 0
    src=h.read_json(args.development/"simulation-ledger-20261202-033511.json")
    row=src["results"][0];k=row["template"]["roles"];raw=row["rawPreAccounts"]
    keys=list(k.values())+([m.FEE] if m.FEE not in k.values() else [])
    by=dict(zip(keys,raw["value"]));global_config=m.config(by[k["global_config"]],"GlobalConfig",m.AMM)["fields"]
    candidates=sorted(set(global_config["buyback_fee_recipients"])-{e.PAYER,s.ZERO})
    
    payer=e.PAYER;secret=a.rpc.rpc.env_key(args.env);requests=0;stop=None;rows=[]
    def call(fn,*params):
        nonlocal requests,stop
        if stop or requests>=32:return "NOT_ATTEMPTED",None
        requests+=1;status,value=fn(secret,*params,requests)
        if status in s.STOP:stop=status
        return status,value
    # Select from an already observed public recipient list using ownership,
    # executable flag and empty-data criteria before any simulation outcome.
    # Also consider the public owner wallets of observed buyback token ATAs.
    # A missing/wrong-owner candidate is retained in the screening report.
    candidates=sorted(set(candidates)|{z["template"]["roles"]["user"] for z in src["results"]}-{payer,s.ZERO})
    # Source reports already retain successful native template transactions.
    # Select public signer accounts from those transactions, not fee PDAs.
    source_hashes={}
    for name in ("amm","curve"):
        path=args.simulation_source/name/"report.json";source_hashes[name]=a.digest(path.read_bytes())
        report=h.read_json(path)
        for entry in report["results"]:
            tx=entry.get("rawTemplateTransaction")
            if not isinstance(tx,dict) or tx.get("meta",{}).get("err",1) is not None:continue
            for ac in tx.get("transaction",{}).get("message",{}).get("accountKeys",[]):
                if isinstance(ac,dict) and ac.get("signer") is True:candidates.append(ac.get("pubkey"))
    candidates=sorted({x for x in candidates if a.key(x) and x!=payer and x!=s.ZERO})[:64]
    def screen(v):
        try:return v.get("executable") is False and m.raw_account(v,s.SYSTEM)==b""
        except (ValueError,TypeError,AttributeError,KeyError):return False
    status,screened=call(m.rpc,[payer]+candidates,row["preSlot"])
    screening={"status":status,"payer":payer,"candidates":candidates,"selectedRecipient":None,"sourceReportHashes":source_hashes}
    eligible=[]
    if status=="SUCCESS" and isinstance(screened.get("value"),list) and len(screened["value"])==len(candidates)+1:
        vals=screened["value"]
        screening["accounts"]=[{"address":k,"owner":v.get("owner") if isinstance(v,dict) else None,"executable":v.get("executable") if isinstance(v,dict) else None,"systemAccount":screen(v)} for k,v in zip([payer]+candidates,vals)]
        if screen(vals[0]) and l.lamports(vals[0])>=50_000_000:
            eligible=[k for k,v in zip(candidates,vals[1:]) if screen(v)]
    recipient=eligible[0] if eligible else None
    screening["selectedRecipient"]=recipient
    if recipient is None:
        out={"phase":"RUST.4-FULL-C.5R-C11","priorityFeeAndTipQualificationPassed":False,"screening":screening,"rpcRequests":requests,"rpcStopped":stop,"cases":[],**dict.fromkeys(a.FLAGS,False)}
        h.write_json(args.output,out);print(json.dumps(out,indent=2));return 1
    for price,tip in CASES:
        attempts=[]
        for attempt in range(3):
            if attempts:
                previous=attempts[-1]
                pre_slot=(previous.get("pre") or {}).get("context",{}).get("slot")
                sim_slot=(previous.get("simulation") or {}).get("context",{}).get("slot")
                if previous.get("simulationStatus")!="RPC_ERROR_-32016" and previous.get("captureStatus")!="RPC_ERROR_-32016" and not (type(pre_slot)==int and type(sim_slot)==int and pre_slot!=sim_slot):break
            z={"microLamportsPerCU":price,"tipLamports":tip,"expectedPriorityLamports":priority(price),"attempt":attempt+1}
            attempts.append(z)
            status,pre=call(m.rpc,[payer,recipient],row["preSlot"]);z["captureStatus"]=status
            if status!="SUCCESS":continue
            z["pre"]=pre
            try:
                slot=pre["context"]["slot"];p0,r0=pre["value"]
                if any(m.raw_account(v,s.SYSTEM)!=b"" or v["executable"] is not False for v in (p0,r0)) or l.lamports(p0)<50_000_000:raise ValueError("system accounts unavailable")
            except (ValueError,TypeError,KeyError,IndexError) as err:z["reason"]=str(err);continue
            encoded=wire(payer,recipient,price,tip)
            status,sim=call(s.simulate,encoded,[payer,recipient],slot);z["simulationStatus"]=status
            if status!="SUCCESS":continue
            z["pre"]=pre;z["simulation"]=sim
            if sim.get("context",{}).get("slot")!=slot:continue
            try:
                v=sim["value"];pa,ra=v["accounts"];fee=v["fee"]
                exact=sim["context"]["slot"]==slot and v["err"] is None and type(fee)==int and fee>=priority(price) and l.lamports(pa)-l.lamports(p0)==-fee-tip and l.lamports(ra)-l.lamports(r0)==tip and all(m.raw_account(x,s.SYSTEM)==b"" for x in (pa,ra))
            except (ValueError,KeyError,TypeError,IndexError):exact=False;fee=None
            z["nativeLamportLedgerExact"]=exact;z["fee"]=fee
            bh=sim["value"].get("replacementBlockhash");status="SUCCESS" if isinstance(bh,dict) and bh.get("blockhash") else "UNAVAILABLE"
            if status=="SUCCESS":bh={"value":bh}
            if status=="SUCCESS":
                status,fr=call(e.rpc,"getFeeForMessage",[e.message_for_fee(encoded,bh["value"]["blockhash"]),{"commitment":"confirmed","minContextSlot":slot}])
                z["feeForMessage"]=fr;z["feeScheduleExact"]=status=="SUCCESS" and fr["value"]==fee and fr["context"]["slot"]>=slot
        rows.append(attempts[-1]|{"attemptHistory":attempts})
    base=rows[0].get("fee");passed=type(base)==int and len(rows)==len(CASES) and all(z.get("nativeLamportLedgerExact") and z.get("feeScheduleExact") and z.get("fee")==base+z["expectedPriorityLamports"] for z in rows)
    out={"phase":"RUST.4-FULL-C.5R-C11","screening":screening,"priorityFeeAndTipQualificationPassed":passed,"baseFeeLamports":base,"cases":rows,"rpcRequests":requests,"rpcStopped":stop,
        **dict.fromkeys(a.FLAGS,False),"limitations":["Standalone unsigned system-transfer controls, not relay inclusion probability or Jito bundle acceptance. Explicit tip and network fee components only; no actual payment or trade."]}
    h.write_json(args.output,out);print(json.dumps(out|{"cases":[{k:v for k,v in z.items() if k not in ("pre","simulation","attemptHistory")} for z in rows]},indent=2));return 0 if passed else 1
if __name__=="__main__":raise SystemExit(main())
