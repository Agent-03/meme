#!/usr/bin/env python3
"""Independent, later-cohort native AMM simulation and transaction cost evidence.
No real signing, submission or account mutation. Fixed candidates before RPC.
"""
import argparse
import category4_c12_support as closeout
import base64
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import urllib.request
import urllib.parse
import urllib.error

HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
l=load("ledger","category4-simulation-ledger.py")
q=load("prospective","category4-prospective-v3.py")
s=l.s;m=l.m;a=l.a;n=l.n;h=a.h;g=s.g
LOADER="BPFLoaderUpgradeab1e11111111111111111111111"
PAYER="ARu4n5mFdZogZAravu7CcizaojWnS6oqka37gdLT5SZn"
EXCLUDED_POOLS={"2UfVQX41dTGvG41cv493kjtLRD5MkFsc9wMaVFBnBULQ",l.SOL_POOL}
SIZES=(1,100)
PER_QUOTE=2
CAP=384
def rpc(secret,method,params,index):
    # Deliberately fixed read-only allowlist.
    if method not in {"getAccountInfo","getLatestBlockhash","getFeeForMessage","getMinimumBalanceForRentExemption"}:raise ValueError("RPC method outside read-only scope")
    body=json.dumps({"jsonrpc":"2.0","id":index,"method":method,"params":params}).encode()
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    req=urllib.request.Request("https://mainnet.helius-rpc.com/?"+urllib.parse.urlencode({"api-key":secret}),data=body,headers={"Content-Type":"application/json"})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=30) as res:raw=res.read(32*1024*1024+1)
        if len(raw)>32*1024*1024:return "RESPONSE_TOO_LARGE",None
        v=json.loads(raw)
        if v.get("id")!=index:return "RPC_ID_MISMATCH",None
        if "error" in v:return "RPC_ERROR_"+str(v["error"].get("code")),None
        return ("SUCCESS",v["result"]) if "result" in v else ("INVALID_RESULT",None)
    except urllib.error.HTTPError as e:return "HTTP_"+str(e.code),None
    except (ValueError,TypeError,OSError):return "TRANSPORT_OR_RESPONSE_ERROR",None
def program_data(result,minimum):
    slot=result["context"]["slot"];v=result["value"]
    if type(slot)!=int or slot<minimum:raise ValueError("program data context below required slot: "+str(slot))
    if not isinstance(v,dict):raise ValueError("program data account absent")
    if v.get("owner")!=LOADER:raise ValueError("program data owner mismatch: "+str(v.get("owner")))
    if v.get("executable") is not False:raise ValueError("program data executable flag mismatch: "+str(v.get("executable")))
    if v["data"][1]!="base64":raise ValueError("program data encoding")
    b=base64.b64decode(v["data"][0],validate=True)
    if len(b)<49 or b[:4]!=bytes([3,0,0,0]) or b[12] not in (0,1) or b[45:49]!=b"\x7fELF":raise ValueError("program data layout")
    deployed=int.from_bytes(b[4:12],"little")
    if deployed>slot:raise ValueError("program deployment slot")
    return {"captureSlot":slot,"deploymentSlot":deployed,"accountSha256":a.digest(b),"executableSha256":a.digest(b[45:]),"executableBytes":len(b)-45}
def select(directory,plan):
    lo,hi,slot=plan["afterExclusive"],plan["throughInclusive"],plan["minimumExclusiveSlot"]
    out=[];groups=collections.Counter();used=set();diagnostics=collections.Counter()
    with h.readonly(directory) as db:
        if h.checkpoint(db,lo)!=plan["afterHash"]:raise ValueError("cohort start changed")
        cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        if cursor<hi:raise ValueError("cohort not projected")
        checkpoint=h.checkpoint(db,hi)
        rows=db.execute("""SELECT t.key,e.signature,t.slot,t.receipt_id,e.body,t.mint,t.pair,t.side,t.quote_symbol
            FROM trade t JOIN event e ON e.key=t.key WHERE t.receipt_id>? AND t.receipt_id<=? AND t.slot>?
            AND t.price_kind='AMM_EXECUTION_PRICE' AND t.side='buy' AND t.quote_symbol IN ('SOL','USDC')
            ORDER BY t.receipt_id DESC,t.ordinal DESC,t.key LIMIT 200001""",(lo,hi,slot))
        for i,row in enumerate(rows):
            if i>=200000:raise ValueError("candidate inventory limit")
            v,reason=s.candidate(row,hi)
            if reason:diagnostics[reason]+=1;continue
            if json.loads(row[4]).get("admission",{}).get("retrospectiveRepair"):continue
            # Exclude known special-mode event evidence before freezing;
            # the current account capture remains the authoritative screen.
            f=v["fields"]
            if f.get("holder_rewards") not in (None,"0") or f.get("holder_rewards_bps") not in (None,"0") or f.get("cashback") not in (None,"0"):
                diagnostics["SPECIAL_EVENT_MODE"]+=1;continue
            pool=v["pool"];quote=v["quoteMint"]
            if pool in EXCLUDED_POOLS or pool in used or groups[quote]>=PER_QUOTE:continue
            if m.canonical_pool(v["mint"],quote)!=pool:continue
            used.add(pool);groups[quote]+=1;out.append(v)
            if len(out)==2*PER_QUOTE:break
    return {"checkpointHash":checkpoint,"candidates":out,"selectionCounts":dict(groups),"selectionDiagnostics":dict(diagnostics)}
def message_for_fee(encoded,blockhash):
    b=bytearray(base64.b64decode(encoded,validate=True));key=n.decode(blockhash)
    if len(key)!=32 or b[0]!=1 or any(b[1:65]):raise ValueError("unexpected unsigned legacy transaction")
    msg=b[65:];pos=3;count=0;shift=0
    while True:
        v=msg[pos];pos+=1;count|=(v&127)<<shift
        if not v&128:break
        shift+=7
        if shift>14:raise ValueError("message account count")
    pos+=count*32
    if msg[pos:pos+32]!=bytes(32):raise ValueError("unexpected original blockhash")
    msg[pos:pos+32]=key
    return base64.b64encode(msg).decode()
def negative_message(t,setup,pred):
    # Identical setup and swaps, first max quote limit reduced by one.
    import copy
    pl=copy.deepcopy(pred);payment=pl["steps"][0]["prediction"]["payment"]
    if payment<=1:raise ValueError("slippage control not applicable")
    pl["steps"][0]["prediction"]["payment"]=payment-1
    return l.message(t,setup,pl)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--qualification",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True);p.add_argument("--original",type=Path,required=True);p.add_argument("--root",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true")
    args=p.parse_args()
    if args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    plan=h.read_json(args.qualification/"plan.json")
    if plan["phase"]!="RUST.4-FULL-C.7-PLAN":raise ValueError("wrong independent plan")
    # Use the same binary/source fingerprint as reserve qualification.
    from types import SimpleNamespace
    if plan["frozenArtifacts"]!=closeout.fingerprint(q,SimpleNamespace(binary=HERE.parent/"target/release/meme-fee-holdout",native_binary=HERE.parent/"target/release/meme-category4-evidence")):raise ValueError("qualification source changed")
    args.root.mkdir(parents=True,exist_ok=False)
    mp=args.root/"manifest.json"
    manifest,prior,prior_sha,original,original_sha=closeout.sources(h,args.qualification,args.prior,args.original,"amm")
    h.write_json(mp,manifest)
    if manifest["planSha256"]!=a.digest((args.qualification/"plan.json").read_bytes()):raise ValueError("manifest plan mismatch")
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,plan["throughInclusive"])!=manifest["checkpointHash"]:raise ValueError("selection checkpoint changed")
    if not args.execute:print(json.dumps(manifest,indent=2));return 0
    outpath=args.root/"report.json"
    if outpath.exists():raise ValueError("preserve first independent result")
    secret=a.rpc.rpc.env_key(args.env);requests=0;stop=None;results=[]
    def call(fn,*params):
        nonlocal requests,stop
        if stop or requests>=CAP:return "NOT_ATTEMPTED",None
        requests+=1;status,value=fn(secret,*params,requests)
        if status in s.STOP:stop=status
        return status,value
    def generic(method,params):
        return call(rpc,method,params)
    for w in manifest["candidates"]:
        entry={"witness":w,"status":"NOT_ATTEMPTED","cases":[]};results.append(entry)
        old_entry=closeout.entry_for(prior,w)
        original_entry=closeout.entry_for(original,w)
        tx=closeout.saved_template(a.rpc.identity,w,old_entry,original_entry)
        if tx is not None:
            status="SUCCESS";entry["templateReused"]=True
        else:
            status,tx=call(a.rpc.rpc.fetch,w["signature"])
        entry["status"]=status
        if status!="SUCCESS":
            entry["cases"]=[z|{"reusedFromPriorReport":True} for z in (old_entry or {}).get("cases",[])]
            continue
        entry["rawTemplateTransaction"]=tx;t=s.template(tx,w)
        if t is None:entry["status"]="DIRECT_TEMPLATE_UNAVAILABLE";continue
        roles=s.SCHEMA["instructions"][t["instruction"]]["accounts"]
        if roles!=s.SCHEMA["instructions"]["buy_v2"]["accounts"]:entry["status"]="ROLE_LAYOUT_UNSUPPORTED";continue
        k=dict(t["roles"]);k["user"]=PAYER
        for side in ("base","quote"):k["user_"+side+"_token_account"]=l.ata(PAYER,k[side+"_token_program"],k[side+"_mint"])
        k["user_volume_accumulator"]=m.pda(m.AMM,b"user_volume_accumulator",n.decode(PAYER))
        t={"instruction":"buy_v2","roles":k};entry["template"]=t
        keys=list(k.values())+([m.FEE] if m.FEE not in k.values() else [])
        for size in SIZES:
            old_case=next((x for x in (old_entry or {}).get("cases",[]) if x["sizeTokens"]==size),None)
            if old_case and (stop or not closeout.can_resume(old_case,prior)):
                entry["cases"].append(old_case|{"reusedFromPriorReport":True})
                continue
            if stop:
                entry["cases"].append({"sizeTokens":size,"status":"NOT_ATTEMPTED","reason":"PROVIDER_STOPPED"})
                continue
            attempts=[]
            for attempt in range(3):
                if attempts and (stop or not closeout.retryable(attempts[-1])):break
                closeout.pace()
                z={"sizeTokens":size,"status":"NOT_ATTEMPTED","attempt":attempt+1}
                attempts.append(z)
                status,raw=call(m.rpc,keys,w["slot"]);z["status"]=status
                if status!="SUCCESS":continue
                z["rawPreAccounts"]=raw
                try:
                    pre,setup,missing=l.capture(t,raw,keys,w["slot"]);pre,setup,fund,pl=l.prepare(t,pre,setup,size)
                    encoded,ix=l.message(t,setup,pl);negative,nix=negative_message(t,setup,pl)
                except (ValueError,TypeError,KeyError,AttributeError,OverflowError) as err:z["status"]="PRECONDITION_UNAVAILABLE";z["reason"]=str(err);continue
                z["prediction"]=pl;z["instructions"]=ix;z["preSlot"]=pre[0]
                post=s.post_keys(t)+[k["user"],k["user_volume_accumulator"]]
                status,sim=call(s.simulate,encoded,post,pre[0]);z["status"]=status
                if status!="SUCCESS":z["simulationRpcEvidence"]=sim
                if status!="SUCCESS":continue
                z["rawSimulation"]=sim;v=l.verify(t,pre,sim,pl,ix,fund,missing);z["verification"]=v;z["status"]=v["status"]
                if v["status"]!="MATCHED_SWAP_AND_LAMPORT_LEDGER":continue
                slot=pre[0];pool=pre[2]["accounts"];f=pool["pool"]["fields"]
                cap=(int(pool["quoteVault"]["amountRaw"])+f["virtual_quote_reserves"])*int(pool["baseMint"]["supplyRaw"])//int(pool["baseVault"]["amountRaw"])
                tiers=pool["feeConfig"]["fields"]["fee_tiers" if w["quoteMint"]==m.SOL else "stable_fee_tiers"]
                expected=g.tier(tiers,cap)["fees"];fee_plan={"feeConfigKey":k["fee_config"],"quoteMint":w["quoteMint"],"captureSlot":slot,"feeConfigAccount":pre[1][k["fee_config"]]}
                status,nr=call(s.simulate,negative,[],slot);z["negativeStatus"]=status
                if status=="SUCCESS":
                    z["rawNegativeSimulation"]=nr
                    z["slippageRejectedSameSlot"]=nr.get("context",{}).get("slot")==slot and nr.get("value",{}).get("err")=={"InstructionError":[len(nix)-2,{"Custom":6004}]}
                if closeout.retryable(z):continue
                status,fr=call(g.simulate,PAYER,fee_plan,cap);z["feeGetterStatus"]=status
                if status=="SUCCESS":
                    z["rawFeeGetter"]=fr;z["feeGetter"]=g.verify(fee_plan,cap,expected,fr)
                # Rent exemption for newly created accounts; no inferred fee from
                # account balance alone. Existing account top-ups remain unqualified.
                rents=[];ledger=v["lamportLedger"]
                for role,delta in ledger["observedAccountFundingLamports"].items():
                    if not delta:continue
                    if pre[1][k[role]] is not None:rents.append({"role":role,"status":"EXISTING_ACCOUNT_TOPUP_UNVERIFIED"});continue
                    ac=dict(zip(post,sim["value"]["accounts"]))[k[role]]
                    size_bytes=len(m.raw_account(ac));status,rv=generic("getMinimumBalanceForRentExemption",[size_bytes,{"commitment":"confirmed"}])
                    rents.append({"role":role,"size":size_bytes,"funding":delta,"rent":rv,"status":status,"exact":status=="SUCCESS" and type(rv)==int and rv==delta})
                z["rentChecks"]=rents
                bh=sim["value"].get("replacementBlockhash");status="SUCCESS" if isinstance(bh,dict) and bh.get("blockhash") else "UNAVAILABLE"
                if status=="SUCCESS":bh={"value":bh}
                z["blockhashStatus"]=status
                if status=="SUCCESS":
                    z["rawBlockhash"]=bh
                    status,fee=generic("getFeeForMessage",[message_for_fee(encoded,bh["value"]["blockhash"]),{"commitment":"confirmed","minContextSlot":slot}])
                    z["feeMessageStatus"]=status;z["rawFeeForMessage"]=fee
                    z["baseNetworkFeeExact"]=status=="SUCCESS" and fee["context"]["slot"]>=slot and fee["value"]==ledger["nativeFeeReportedLamports"]
                # Fetch executable bytes for each program used in AMM arithmetic.
                # Captures after the simulation cannot prove a same-bank executable
                # unless the deployment slot is no later than the simulation slot.
                programs={}
                for label in ("ammProgram","feeProgram"):
                    addr=pool[label].get("programDataAddress")
                    if not addr:programs[label]={"status":"PROGRAM_DATA_ADDRESS_MISSING"};continue
                    status,pd=generic("getAccountInfo",[addr,{"encoding":"base64","commitment":"confirmed","minContextSlot":slot}])
                    try:
                        if status!="SUCCESS":raise ValueError(status)
                        z.setdefault("rawProgramData",{})[label]=pd
                        programs[label]=program_data(pd,slot)|{"address":addr,"status":"CAPTURED"}
                    except (ValueError,TypeError,KeyError,IndexError) as err:programs[label]={"status":"UNAVAILABLE","reason":str(err)}
                z["programData"]=programs
                z["checks"]={"matchedLedger":True,"feeGetterExact":z.get("feeGetter",{}).get("status")=="NATIVE_FEE_GETTER_EXACT",
                    "slippageRejectedSameSlot":z.get("slippageRejectedSameSlot",False),"rentExact":all(x.get("exact") is True for x in rents),
                    "baseNetworkFeeExact":z.get("baseNetworkFeeExact",False),
                    "programBytesCaptured":all(x.get("status")=="CAPTURED" and x["deploymentSlot"]<=slot for x in programs.values())}
                z["knownScopeExact"]=all(z["checks"].values())

            entry["cases"].append(attempts[-1])
            entry.setdefault("attemptHistory",[]).append({"sizeTokens":size,"attempts":attempts})
    cases=[z for x in results for z in x["cases"]]
    groups=manifest["selectionCounts"]
    qualified=len(results)==2*PER_QUOTE and all(groups.get(x)==PER_QUOTE for x in (m.SOL,m.USDC)) and len(cases)==2*PER_QUOTE*len(SIZES) and all(z.get("knownScopeExact") is True for z in cases)
    report={"phase":"RUST.4-FULL-C.3R-C12","priorReportSha256":prior_sha,"originalReportSha256":original_sha,"manifestSha256":a.digest(mp.read_bytes()),"results":results,"rpcRequests":requests,"rpcStopped":stop,
        "selectedPools":len(results),"cases":len(cases),"knownScopeExactCases":sum(z.get("knownScopeExact",False) for z in cases),
        "independentAmmKnownScopePassed":qualified,"independentCurveSimulationPassed":False,"priorityFeeAndTipQualificationPassed":False,
        **dict.fromkeys(a.FLAGS,False),"limitations":["Fixed later receipt and slot population; no replacement after RPC failures. Development payer reused only for unsigned simulations.",
        "Known standard v2 AMM fields, zero compute-price/tip instructions; priority fee and tip variation not qualified.",
        "ProgramData captured and hashed, not reproducible build/source attestation; fee/rent RPC contexts may be later.",
        "Curve simulation, opaque fields, alternative routes and transfer-affecting extensions remain unqualified. No live signing or submission."]}
    h.write_json(outpath,report)
    print(json.dumps({k:v for k,v in report.items() if k!="results"}|{"caseResults":[{"identity":x["witness"].get("pool",x["witness"].get("mint")),"status":x["status"],"cases":[{"size":z.get("sizeTokens"),"status":z["status"],"exact":z.get("knownScopeExact",False),"reason":z.get("reason"),"preSlot":z.get("preSlot"),"positiveSlot":(z.get("rawSimulation") or {}).get("context",{}).get("slot"),"negativeSlot":(z.get("rawNegativeSimulation") or {}).get("context",{}).get("slot"),"negativeError":(z.get("rawNegativeSimulation") or {}).get("value",{}).get("err"),"checks":z.get("checks"),"attempt":z.get("attempt"),"reused":z.get("reusedFromPriorReport",False)} for z in x["cases"]]} for x in results],"report":str(outpath)},indent=2))
    return 0 if qualified else 1
if __name__=="__main__":raise SystemExit(main())
