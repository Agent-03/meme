#!/usr/bin/env python3
"""B.5: SOL/USDC sequential simulation with temporary simulated account setup.
No signer keys, real account creation, signing, or transaction submission.
"""
import argparse
import base64
import collections
import importlib.util
import json
from pathlib import Path
import struct

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("roundtrip",HERE/"category4-roundtrip.py")
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
s=r.s;m=r.m;a=r.a;n=r.n
SOL_POOL="8ggRqgfuCZgPWqpp6YoWVKHMmpFsuMsTtANMaCb8adHc"
SOURCE_HASH="e4d596d9cf4de0898d37babf52f44e7f1ba9c4a06a450e9600a3ca864ee7ec9f"
SOL_SOURCE_HASH="afbd6df3d1e12312bc13e74fc166e954d2d2e567f0e1bd4eb4e697a5779a627e"
def ata(owner,token,mint):
    return m.pda(s.ATA_PROGRAM,n.decode(owner),n.decode(token),n.decode(mint))
def lamports(account):
    if account is None:return 0
    v=account["lamports"]
    if type(v)!=int or not 0<=v<=s.MAX:raise ValueError("invalid lamport balance")
    return v
def source(swap,roundtrip,sol):
    if a.digest(swap.read_bytes())!=SOURCE_HASH:raise ValueError("wrong successful swap source")
    old,w,t,extra,_=r.source(swap)
    rt=json.loads(roundtrip.read_text())
    if rt["phase"]!="RUST.4-FULL-B.4" or rt["sourceReportSha256"]!=SOURCE_HASH or rt["sizesTokens"]!=[1,100] or rt["roundTripsExact"]!=2:raise ValueError("wrong roundtrip source")
    if [x["sizeTokens"] for x in rt["results"]]!=[1,100]:raise ValueError("roundtrip population mismatch")
    for entry in rt["results"]:
        pre=s.context(t,entry["rawPreAccounts"],extra)
        pl=r.plan(t,pre,entry["sizeTokens"])
        if a.h.stable(pl)!=a.h.stable(entry["prediction"]) or a.h.stable(r.compare(t,pre,entry["rawSimulation"],pl))!=a.h.stable(entry["verification"]):raise ValueError("prior roundtrip failed reproduction")
        if not entry["verification"]["knownEconomicsExact"]:raise ValueError("prior roundtrip not exact")
    if a.digest(sol.read_bytes())!=SOL_SOURCE_HASH:raise ValueError("wrong SOL template archive")
    src=json.loads(sol.read_text())
    if src["phase"]!="RUST.4-FULL-B.3S" or src["manifestSha256"]!=r.MANIFEST or src["checkpointHash"]!=r.CHECKPOINT:raise ValueError("wrong template provenance")
    rows=[x for x in src["results"] if x["witness"]["pool"]==SOL_POOL and x["witness"]["side"]=="buy"]
    if len(rows)!=1:raise ValueError("SOL template unavailable")
    z=rows[0];sw=z["witness"];st=s.template(z["rawTemplateTransaction"],sw)
    if st is None or sw["quoteMint"]!=m.SOL:raise ValueError("SOL native template failed")
    if s.SCHEMA["instructions"][st["instruction"]]["accounts"]!=s.SCHEMA["instructions"]["buy_v2"]["accounts"]:raise ValueError("SOL role mismatch")
    # Use the public simulation-only payer of the successful USDC template.
    # Replace only user-related addresses, all other roles retain native provenance.
    k=dict(st["roles"]);k["user"]=t["roles"]["user"]
    for side in ("base","quote"):
        k["user_"+side+"_token_account"]=ata(k["user"],k[side+"_token_program"],k[side+"_mint"])
    k["user_volume_accumulator"]=m.pda(m.AMM,b"user_volume_accumulator",n.decode(k["user"]))
    st={"instruction":"buy_v2","roles":k}
    s.message_keys(st)
    return old,[(w,t,100),(sw,st,1)]

def capture(t,result,keys,minimum):
    k=t["roles"];slot=result.get("context",{}).get("slot");values=result.get("value")
    if type(slot)!=int or slot<minimum or not isinstance(values,list) or len(values)!=len(keys):raise ValueError("capture context mismatch")
    by=dict(zip(keys,values));q=k["quote_mint"]
    w={"pool":k["pool"],"mint":k["base_mint"],"quoteMint":q,"slot":slot,"baseVault":k["pool_base_token_account"],"quoteVault":k["pool_quote_token_account"]}
    ck=m.request_keys(w);ins=m.inspect(w,ck,{"context":{"slot":slot},"value":[by[z] for z in ck]});p=ins["accounts"]
    if not ins["allAccountsParsed"] or not ins["poolIdentityBound"] or not ins["mintVaultProgramAgreement"] or ins["counterCandidate"] is None:raise ValueError("pool/config state unavailable")
    f=p["pool"]["fields"];gm=p["globalConfig"]["fields"]
    if q not in (m.SOL,m.USDC) or f["is_mayhem_mode"] or f["is_cashback_coin"] or f["is_holder_reward"] or f["can_edit_creator_fee"] or f["creator_fee_bps"]!=0 or gm["disable_flags"]&24:raise ValueError("special/disabled pool")
    if p["quoteMint"]["decimals"]!=(9 if q==m.SOL else 6):raise ValueError("quote decimals")
    payer=by[k["user"]]
    if not isinstance(payer,dict) or payer.get("owner")!=s.SYSTEM or payer.get("executable") is not False or m.raw_account(payer,s.SYSTEM)!=b"" or lamports(payer)<50_000_000:raise ValueError("public simulation payer not funded/system-owned")
    rec=s.recipient_account(k["buyback_fee_recipient"],by[k["buyback_fee_recipient"]],q,k["quote_token_program"],gm["buyback_fee_recipients"])
    checks={"buybackRecipient":rec};setup=[];missing=[]
    users={}
    for side,label,native,issuer in (("base","base",False,False),("quote","quote",q==m.SOL,q==m.USDC)):
        v=p[label+"Vault"];mint=p[label+"Mint"];token=k[side+"_token_program"]
        if v["ownerProgram"]!=token or not s.account_screen(v,mint,native,issuer):raise ValueError("pool token screen: "+side)
        key=k["user_"+side+"_token_account"];ac=by[key]
        if ac is None:
            if key!=ata(k["user"],token,k[side+"_mint"]):raise ValueError("missing noncanonical user token account")
            # Expected initial inventory after explicit ATA creation, not observed bytes.
            user={"amountRaw":"0","expectedAfterCreation":True}
            setup.append({"program":s.ATA_PROGRAM,"accounts":[k["user"],key,k["user"],k[side+"_mint"],s.SYSTEM,token],"data":"01","kind":"createATA"})
            missing.append(side)
        else:
            user=m.vault(ac,k[side+"_mint"],k["user"])
            if user["ownerProgram"]!=token or not s.account_screen(user,mint,native,issuer):raise ValueError("user token screen: "+side)
            if native and lamports(ac)!=int(user["amountRaw"])+int(user["nativeReserveRaw"]):raise ValueError("unsynced wrapped SOL account")
        users[side]=user
    # Check quote WSOL vault and recipient native lamports before any prediction.
    if q==m.SOL:
        for role,owner in (("pool_quote_token_account",k["pool"]),("buyback_fee_recipient",rec["wallet"])):
            ac=by[k[role]];v=m.vault(ac,q,owner)
            if lamports(ac)!=int(v["amountRaw"])+int(v["nativeReserveRaw"]):raise ValueError("unsynced native quote reserve: "+role)
    return (slot,by,ins,users["base"],users["quote"],checks),setup,missing

def prepare(t,pre,setup,size):
    k=t["roles"];p=pre[2]["accounts"];f=p["pool"]["fields"];q=k["quote_mint"];st=r.start_state(pre)
    if not 0<=p["baseMint"]["decimals"]<=9:raise ValueError("unsupported decimals")
    amount=size*10**p["baseMint"]["decimals"];tiers=p["feeConfig"]["fields"]["fee_tiers" if q==m.SOL else "stable_fee_tiers"]
    first=s.economics(st["base"],st["quote"],st["offset"],int(p["baseMint"]["supplyRaw"]),tiers,amount,True,f["coin_creator"])
    if first is None or first["payment"]>(10_000_000 if q==m.SOL else 1_000_000):raise ValueError("research amount unavailable")
    fund=max(0,first["payment"]-st["userQuote"])
    if fund:
        if q!=m.SOL:raise ValueError("USDC inventory unavailable")
        setup=setup+[{"program":s.SYSTEM,"accounts":[k["user"],k["user_quote_token_account"]],"data":struct.pack("<IQ",2,fund).hex(),"kind":"wrapFunding"},
                     {"program":m.LEGACY,"accounts":[k["user_quote_token_account"]],"data":"11","kind":"syncNative"}]
    slot,by,ins,ub,uq,checks=pre
    adjusted=(slot,by,ins,ub,uq|{"amountRaw":str(int(uq["amountRaw"])+fund)},checks)
    return adjusted,setup,fund,r.plan(t,adjusted,size)
def message(t,setup,pl):
    k=t["roles"];keys,ro=s.message_keys(t);keys=list(keys)
    if any(x["program"]==s.ATA_PROGRAM for x in setup):keys.append(s.ATA_PROGRAM);ro+=1
    instructions=list(setup)
    for p,name in zip(pl["steps"],("buy_v2","sell_v2")):
        roles=s.SCHEMA["instructions"][name]["accounts"]
        if roles!=s.SCHEMA["instructions"][t["instruction"]]["accounts"]:raise ValueError("role mismatch")
        pred=p["prediction"]
        instructions.append({"program":m.AMM,"accounts":[k[x["name"]] for x in roles],
            "data":(bytes(s.SCHEMA["instructions"][name]["discriminator"])+struct.pack("<QQ",pred["baseAmount"],pred["payment"])).hex(),"kind":name})
    if len(instructions)>6 or len(set(keys))!=len(keys):raise ValueError("message bounds")
    msg=bytes([1,0,ro])+s.g.shortvec(len(keys))+b"".join(n.decode(x) for x in keys)+bytes(32)+s.g.shortvec(len(instructions))
    for ix in instructions:
        raw=bytes.fromhex(ix["data"])
        msg+=bytes([keys.index(ix["program"])])+s.g.shortvec(len(ix["accounts"]))+bytes(keys.index(x) for x in ix["accounts"])+s.g.shortvec(len(raw))+raw
    wire=bytes([1])+bytes(64)+msg
    if len(wire)>1232:raise ValueError("transaction packet limit")
    return base64.b64encode(wire).decode(),instructions

def swap_only(v,instructions,post):
    # Validate the full runtime stack, then present only the final two swap
    # roots to the previously validated roundtrip verifier. ATA program is
    # appended to message keys, so existing swap program indexes do not move.
    logs=v.get("logs");groups=v.get("innerInstructions")
    if not isinstance(logs,list) or not isinstance(groups,list):return None
    stack=[];roots=[];chunks=[]
    for line in logs:
        if not isinstance(line,str):return None
        if line.startswith("Program ") and " invoke [" in line:
            p=line.split(" ")[1]
            if not stack:roots.append(p);chunks.append([])
            stack.append(p)
        if stack:chunks[-1].append(line)
        if line.startswith("Program ") and line.endswith(" success"):
            if not stack or stack.pop()!=line.split(" ")[1]:return None
        elif line.startswith("Program ") and " failed:" in line:return None
    if stack or roots!=[x["program"] for x in instructions]:return None
    start=len(instructions)-2;selected=[];seen=set()
    for group in groups:
        i=group.get("index")
        if type(i)!=int or not 0<=i<len(instructions) or i in seen:return None
        seen.add(i)
        if i>=start:selected.append(group|{"index":i-start})
    if len(selected)!=2:return None
    return v|{"logs":chunks[-2]+chunks[-1],"innerInstructions":selected,"accounts":post[:10]}

def costs(t,pre,after,fund,pl,fee,missing):
    k=t["roles"];p=pre[2]["accounts"];q=k["quote_mint"];by=pre[1]
    roles=s.SCHEMA["instructions"][t["instruction"]]["accounts"]
    writable=[x["name"] for x in roles if x["writable"]]
    delta={role:lamports(after[k[role]])-lamports(by[k[role]]) for role in writable}
    outflow=-delta["user"];known=type(fee)==int and 0<=fee<=s.MAX
    conservation=known and sum(delta.values())==-fee
    native_checks={}
    for role,side,owner in (("user_base_token_account","base",k["user"]),("user_quote_token_account","quote",k["user"]),
       ("pool_base_token_account","base",k["pool"]),("pool_quote_token_account","quote",k["pool"]),
       ("buyback_fee_recipient","quote",pre[-1]["buybackRecipient"]["wallet"])):
        ac=after[k[role]];mint=p[side+"Mint"];token=k[side+"_token_program"]
        v=m.vault(ac,k[side+"_mint"],owner);native=side=="quote" and q==m.SOL
        native_checks[role+":postTokenState"]=v["ownerProgram"]==token and s.account_screen(v,mint,native,side=="quote" and q==m.USDC)
        if native:native_checks[role+":nativeLamports"]=lamports(ac)==int(v["amountRaw"])+int(v["nativeReserveRaw"])
    # Net account funding is observed, not an independent rent schedule.
    # For WSOL exclude simulated funding and trade token movements from it.
    rent_delta=dict(delta);rent_delta.pop("user")
    if q==m.SOL:
        first=pl["steps"][0]["pre"];last=pl["steps"][-1]["post"]
        for role,change in (("user_quote_token_account",fund+last["userQuote"]-first["userQuote"]),
            ("pool_quote_token_account",last["quote"]-first["quote"]),("buyback_fee_recipient",last["recipient"]-first["recipient"])):
            rent_delta[role]-=change
    lock=sum(rent_delta.values())
    # New ATAs, pool topup and volume accumulator funding may lock capital.
    # Other accounts cannot acquire/release unexplained lamports.
    allowed={"pool","user_volume_accumulator"}|{"user_"+side+"_token_account" for side in missing}
    allocation=all(v>=0 if role in allowed else v==0 for role,v in rent_delta.items())
    expected=fee+lock+(fund if q==m.SOL else 0) if known else None
    # Existing user's quote account gains/loses token value separately.
    # Across all token accounts trade lamports cancel.
    native_checks["payerOwnerUnchanged"]=after[k["user"]].get("owner")==s.SYSTEM and m.raw_account(after[k["user"]],s.SYSTEM)==b""
    native_checks["allWritableLamportsConserved"]=conservation
    native_checks["accountFundingAllocation"]=allocation
    native_checks["walletOutflowReconciled"]=outflow==expected
    return {"checks":native_checks,"exact":all(native_checks.values()),"writableLamportDeltas":delta,"observedAccountFundingLamports":rent_delta,
            "payerLamportOutflow":outflow,"nativeFeeReportedLamports":fee,"simulatedWrapFundingLamports":fund,
            "accountFundingLamports":lock,"swapNetQuoteRaw":pl["netQuoteRaw"],
            "feePlusAccountFundingLamports":fee+lock if known else None,
            "solCombinedOutflowLamports":fee+lock-pl["netQuoteRaw"] if known and q==m.SOL else None,
            "independentRentScheduleVerified":False,"allTransactionCostsVerified":False}

def verify(t,pre,sim,pl,instructions,fund,missing):
    v=sim.get("value",{});slot=sim.get("context",{}).get("slot")
    if not isinstance(v,dict) or "err" not in v or v["err"] is not None:return {"status":"SIMULATION_REJECTED","slot":slot,"error":v.get("err") if isinstance(v,dict) else None,"logs":(v.get("logs") or [])[-18:] if isinstance(v,dict) else []}
    keys=s.post_keys(t)+[t["roles"][x] for x in ("user","user_volume_accumulator")]
    post=v.get("accounts")
    if not isinstance(post,list) or len(post)!=len(keys):return {"status":"POST_ACCOUNTS_UNAVAILABLE"}
    reduced=swap_only(v,instructions,post)
    if reduced is None:return {"status":"SETUP_SWAP_SCOPE_UNAVAILABLE"}
    econ=r.compare(t,pre,sim|{"value":reduced},pl)
    try:ledger=costs(t,pre,dict(zip(keys,post)),fund,pl,v.get("fee"),missing)
    except (ValueError,TypeError,KeyError,AttributeError,OverflowError) as e:return {"status":"LAMPORT_LEDGER_UNAVAILABLE","reason":str(e),"economics":econ}
    return {"status":"MATCHED_SWAP_AND_LAMPORT_LEDGER" if econ.get("knownEconomicsExact") and ledger["exact"] else "ECONOMICS_OR_LEDGER_UNRECONCILED",
            "slot":slot,"economics":econ,"lamportLedger":ledger}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--swap-report",type=Path,required=True);p.add_argument("--roundtrip-report",type=Path,required=True);p.add_argument("--sol-template-report",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    old,cases=source(args.swap_report,args.roundtrip_report,args.sol_template_report)
    with a.h.readonly(args.directory) as db:
        if a.h.checkpoint(db,old["projectionCursor"])!=r.CHECKPOINT:raise ValueError("source checkpoint mismatch")
    results=[];requests=0;stop=None;secret=a.rpc.rpc.env_key(args.env) if args.execute else None
    for w,t,size in cases:
        k=t["roles"];keys=list(k.values())+([m.FEE] if m.FEE not in k.values() else [])
        entry={"pool":w["pool"],"quote":"SOL" if w["quoteMint"]==m.SOL else "USDC","sizeTokens":size,"status":"PLAN_ONLY","template":t};results.append(entry)
        if not args.execute or stop:continue
        requests+=1;status,raw=m.rpc(secret,keys,w["slot"],requests);entry["status"]=status
        if status in s.STOP:stop=status
        if status!="SUCCESS":continue
        entry["rawPreAccounts"]=raw
        try:
            pre,setup,missing=capture(t,raw,keys,w["slot"])
            adjusted,setup,fund,pl=prepare(t,pre,setup,size)
            encoded,ix=message(t,setup,pl)
            entry.update(prediction=pl,setupKinds=[x["kind"] for x in setup],missingUserAccounts=missing,simulatedWrapFundingLamports=fund,preSlot=pre[0])
        except (ValueError,TypeError,KeyError,AttributeError,OverflowError) as e:entry["status"]="PRECONDITION_UNAVAILABLE";entry["reason"]=str(e);continue
        post=s.post_keys(t)+[k[x] for x in ("user","user_volume_accumulator")]
        requests+=1;entry["simulationAttempted"]=True
        status,sim=s.simulate(secret,encoded,post,pre[0],requests);entry["status"]=status
        if status in s.STOP:stop=status
        if status!="SUCCESS":
            if isinstance(sim,dict) and "rpcError" in sim:entry["rpcError"]=sim["rpcError"]
            continue
        entry["rawSimulation"]=sim;entry["verification"]=verify(t,adjusted,sim,pl,ix,fund,missing);entry["status"]=entry["verification"]["status"]
    out={"phase":"RUST.4-FULL-B.5","sourceRoundtripSha256":a.digest(args.roundtrip_report.read_bytes()),"priorRoundTripsReproduced":2,
         "counts":dict(collections.Counter(x["status"] for x in results)),"rpcRequests":requests,"rpcStopped":stop,
         "simulationAttempts":sum(x.get("simulationAttempted",False) for x in results),"results":results,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Unsigned simulations only; account creation and wrapped SOL funding occur solely within simulation; no real account mutations or submissions.",
                        "SOL template uses the public successful USDC simulation payer and derived canonical ATAs, not historical user inventory.",
                        "Native fee reported by RPC; conservation and account funding reconciliation do not prove independent fee/rent schedules or priority fees.",
                        "Known swap fields only, same-slot and native CPI/log agreement required; two development pools, not an independent holdout."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"results":[{k:v for k,v in x.items() if k not in ("rawPreAccounts","rawSimulation","template")} for x in results],"report":str(args.output)},indent=2))
if __name__=="__main__":main()
