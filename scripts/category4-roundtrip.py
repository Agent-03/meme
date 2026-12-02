#!/usr/bin/env python3
"""Category 4 B.4: unsigned two-step native swap simulation. No submission."""
import argparse
import base64
import collections
import importlib.util
import json
from pathlib import Path
import struct

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("swap",HERE/"category4-swap-simulation.py")
s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
a=s.a;m=s.m;n=s.n
MANIFEST="e72389ae67b1245270db7f8987220005d2c8bd0f8a270f6357216eabd987b028"
CHECKPOINT="b03874055e508ec151e39ce43dd6f927b36ee597435e39db6a0ec1afb1f9a795"
POOL="2UfVQX41dTGvG41cv493kjtLRD5MkFsc9wMaVFBnBULQ"
SIZES=(1,100)
def start_state(pre):
    _,_,ins,ub,uq,checks=pre
    p=ins["accounts"];f=p["pool"]["fields"]
    return {"base":int(p["baseVault"]["amountRaw"]),"quote":int(p["quoteVault"]["amountRaw"]),
            "protocol":f["protocol_fees"],"creator":f["creator_fees"],"offset":f["virtual_quote_reserves"],
            "userBase":int(ub["amountRaw"]),"userQuote":int(uq["amountRaw"]),
            "recipient":int(checks["buybackRecipient"]["amountRaw"])}
def valid(st):
    return (all(type(v)==int and 0<=v<=s.MAX for k,v in st.items() if k!="offset")
            and -2**127<=st["offset"]<2**127 and 0<st["quote"]+st["offset"]<=s.MAX
            and st["protocol"]+st["creator"]<=st["quote"] and st["base"]>0)
def advance(st,amount,buy,supply,tiers,creator,bps):
    if not valid(st) or type(bps)!=int or not 0<=bps<=10000:raise ValueError("unsupported starting state")
    p=s.economics(st["base"],st["quote"],st["offset"],supply,tiers,amount,buy,creator)
    if p is None:raise ValueError("conditional amount unavailable")
    lp,pf,cf=p["fees"];bb=pf*bps//10000
    if buy and p["payment"]>st["userQuote"]:raise ValueError("quote inventory unavailable")
    if not buy and (amount>st["userBase"] or p["gross"]>st["quote"]-st["protocol"]-st["creator"]):raise ValueError("base inventory or conservative reserve cap")
    sg=1 if buy else -1;dp=pf-bb
    end={"base":st["base"]-sg*amount,"quote":st["quote"]+sg*p["payment"]-bb,
         "protocol":st["protocol"]+dp,"creator":st["creator"]+cf,"offset":st["offset"]-dp-cf,
         "userBase":st["userBase"]+sg*amount,"userQuote":st["userQuote"]-sg*p["payment"],
         "recipient":st["recipient"]+bb}
    if not valid(end):raise ValueError("conditional state bounds")
    return {"side":"buy" if buy else "sell","pre":st,"prediction":p|{"buybackRaw":bb,"buybackBps":bps},"post":end}
def plan(t,pre,size):
    p=pre[2]["accounts"];f=p["pool"]["fields"];q=t["roles"]["quote_mint"]
    if q not in (m.SOL,m.USDC):raise ValueError("unsupported quote")
    supply=int(p["baseMint"]["supplyRaw"]);dec=p["baseMint"]["decimals"]
    if not 0<=dec<=9:raise ValueError("unsupported decimals")
    amount=size*10**dec;st=start_state(pre)
    if amount>st["base"]//10000:raise ValueError("size exceeds reserve bound")
    tiers=p["feeConfig"]["fields"]["fee_tiers" if q==m.SOL else "stable_fee_tiers"]
    bps=p["globalConfig"]["fields"]["buyback_basis_points"]
    buy=advance(st,amount,True,supply,tiers,f["coin_creator"],bps)
    if buy["prediction"]["payment"]>(10_000_000 if q==m.SOL else 1_000_000):raise ValueError("research budget bound")
    sell=advance(buy["post"],amount,False,supply,tiers,f["coin_creator"],bps)
    return {"supply":supply,"creator":f["coin_creator"],"steps":[buy,sell],
            "netQuoteRaw":sell["post"]["userQuote"]-st["userQuote"]}
def wire(t,steps):
    if len(steps)!=2 or [p["side"] for p in steps]!=["buy","sell"]:raise ValueError("only fixed round trip")
    k=t["roles"];keys,ro=s.message_keys(t)
    msg=bytes([1,0,ro])+s.g.shortvec(len(keys))+b"".join(n.decode(x) for x in keys)+bytes(32)+bytes([2])
    for p,name in zip(steps,("buy_v2","sell_v2")):
        roles=s.SCHEMA["instructions"][name]["accounts"]
        if roles!=s.SCHEMA["instructions"][t["instruction"]]["accounts"]:raise ValueError("instruction role mismatch")
        pred=p["prediction"];amount=pred["baseAmount"];limit=pred["payment"]
        if not 0<amount<=s.MAX or not 0<limit<=s.MAX:raise ValueError("invalid bounds")
        data=bytes(s.SCHEMA["instructions"][name]["discriminator"])+struct.pack("<QQ",amount,limit)
        msg+=bytes([keys.index(m.AMM)])+s.g.shortvec(len(roles))+bytes(keys.index(k[r["name"]]) for r in roles)+s.g.shortvec(len(data))+data
    return base64.b64encode(bytes([1])+bytes(64)+msg).decode()
def events(t,v):
    # Both roots must succeed; each must contain exactly one known event.
    logs=v.get("logs")
    if not isinstance(logs,list) or len(logs)>4096:return None
    stack=[];roots=[];by_log=[]
    for line in logs:
        if not isinstance(line,str):return None
        if line.startswith("Program ") and " invoke [" in line:
            p=line.split(" ")[1]
            if not stack:roots.append(p);by_log.append([])
            stack.append(p)
        elif line.startswith("Program ") and line.endswith(" success"):
            if not stack or stack.pop()!=line.split(" ")[1]:return None
        elif line.startswith("Program ") and " failed:" in line:return None
        elif line.startswith("Program data: ") and stack and stack[-1]==m.AMM:
            try:raw=base64.b64decode(line[14:],validate=True)
            except ValueError:return None
            if raw[:8] in (bytes(s.EVENTS["BuyEvent"]["discriminator"]),bytes(s.EVENTS["SellEvent"]["discriminator"])):
                if s.load_event(raw) is None:return None
                by_log[-1].append(raw)
    if stack or roots!=[m.AMM,m.AMM] or any(len(z)!=1 for z in by_log):return None
    groups=v.get("innerInstructions")
    if not isinstance(groups,list) or len(groups)!=2:return None
    keys,_=s.message_keys(t);by_cpi={}
    for group in groups:
        i=group.get("index")
        if type(i)!=int or i not in (0,1) or i in by_cpi or not isinstance(group.get("instructions"),list):return None
        found=[]
        for ix in group["instructions"]:
            if not isinstance(ix,dict):return None
            if "programIdIndex" in ix:
                idx=ix["programIdIndex"]
                if type(idx)!=int or not 0<=idx<len(keys):return None
                program=keys[idx]
            else:program=ix.get("programId")
            if program!=m.AMM:continue
            data=n.decode(ix.get("data"))
            if not data.startswith(n.CPI):continue
            raw=data[len(n.CPI):]
            if raw[:8] not in (bytes(s.EVENTS["BuyEvent"]["discriminator"]),bytes(s.EVENTS["SellEvent"]["discriminator"])):continue
            if ix.get("stackHeight")!=2 or s.load_event(raw) is None:return None
            found.append(raw)
        if len(found)!=1 or found!=by_log[i]:return None
        by_cpi[i]=found[0]
    return [s.load_event(by_cpi[i]) for i in (0,1)]
def check_event(t,step,event,pl):
    name,f,layout=event;st=step["pre"];p=step["prediction"];end=step["post"];buy=step["side"]=="buy";k=t["roles"]
    c={"eventKind":name==("BuyEvent" if buy else "SellEvent"),
       "identity":all(f[j]==k[j] for j in ("pool","user","user_base_token_account","user_quote_token_account")),
       "preReserves":(f["pool_base_token_reserves"],f["pool_quote_token_reserves"],f["virtual_quote_reserves"])==(st["base"],st["quote"],st["offset"]),
       "preUserBalances":(f["user_base_token_reserves"],f["user_quote_token_reserves"])==(st["userBase"],st["userQuote"]),
       "supplyCreator":f["base_supply"]==pl["supply"] and f["coin_creator"]==pl["creator"],
       "retainedRoute":f["protocol_fee_recipient"]==s.ZERO and f["protocol_fee_recipient_token_account"]==s.ZERO and f["cashback"]==0 and f["holder_rewards"]==0,
       "rates":[f[z] for z in ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")]==p["rates"],
       "fees":[f[z] for z in ("lp_fee","protocol_fee","coin_creator_fee")]==p["fees"],
       "baseAmount":f["base_amount_out" if buy else "base_amount_in"]==p["baseAmount"],
       "gross":f["quote_amount_in" if buy else "quote_amount_out"]==p["gross"],
       "payment":f["user_quote_amount_in" if buy else "user_quote_amount_out"]==p["payment"],
       "buybackIndependent":f["buyback_fee_basis_points"]==p["buybackBps"] and f["buyback_fee"]==p["buybackRaw"],
       "creatorCounterPost":f["creator_fee_unclaimed"]==end["creator"]}
    if buy:c["buyInstruction"]=f["ix_name"]=="buy_v2"
    return {"side":step["side"],"checks":c,"exact":all(c.values()),"layout":layout,"event":f}
def compare(t,pre,result,pl):
    slot,by,ins,_,_,_=pre;v=result.get("value",{});ss=result.get("context",{}).get("slot")
    if not isinstance(v,dict) or "err" not in v or v["err"] is not None:return {"status":"SIMULATION_REJECTED","slot":ss,"error":v.get("err") if isinstance(v,dict) else None,"logs":(v.get("logs") or [])[-15:] if isinstance(v,dict) else []}
    es=events(t,v)
    if es is None:return {"status":"ORDERED_CPI_LOG_EVIDENCE_UNAVAILABLE","slot":ss}
    rows=[check_event(t,p,e,pl) for p,e in zip(pl["steps"],es)]
    k=t["roles"];keys=s.post_keys(t);vals=v.get("accounts")
    if not isinstance(vals,list) or len(vals)!=len(keys):return {"status":"POST_ACCOUNTS_UNAVAILABLE","slot":ss,"steps":rows}
    after=dict(zip(keys,vals));p=ins["accounts"]
    try:
        f=m.config(after[k["pool"]],"Pool",m.AMM)["fields"]
        b=m.vault(after[k["pool_base_token_account"]],k["base_mint"],k["pool"])
        q=m.vault(after[k["pool_quote_token_account"]],k["quote_mint"],k["pool"])
        ub=m.vault(after[k["user_base_token_account"]],k["base_mint"],k["user"])
        uq=m.vault(after[k["user_quote_token_account"]],k["quote_mint"],k["user"])
        rec=s.recipient_account(k["buyback_fee_recipient"],after[k["buyback_fee_recipient"]],k["quote_mint"],k["quote_token_program"],p["globalConfig"]["fields"]["buyback_fee_recipients"])
        config=all(m.raw_account(after[k[z]])==m.raw_account(by[k[z]]) and after[k[z]]["owner"]==by[k[z]]["owner"] for z in ("global_config","fee_config","base_mint","quote_mint"))
    except (ValueError,KeyError,TypeError,AttributeError) as e:return {"status":"POST_ACCOUNT_DECODE_FAILED","reason":str(e),"steps":rows,"slot":ss}
    final={"base":int(b["amountRaw"]),"quote":int(q["amountRaw"]),"protocol":f["protocol_fees"],"creator":f["creator_fees"],
           "offset":f["virtual_quote_reserves"],"userBase":int(ub["amountRaw"]),"userQuote":int(uq["amountRaw"]),"recipient":int(rec["amountRaw"])}
    expected=pl["steps"][-1]["post"];checks={"sameSlot":ss==slot,"configMintBytesUnchanged":config,
           "bothOrderedEventsExact":all(x["exact"] for x in rows),"finalStateExact":final==expected,
           "poolIdentityUnchanged":all(f[z]==p["pool"]["fields"][z] for z in ("base_mint","quote_mint","pool_base_token_account","pool_quote_token_account","coin_creator"))}
    ok=all(checks.values())
    return {"status":"MATCHED_ROUND_TRIP_KNOWN_FIELDS" if ok else "ROUND_TRIP_UNRECONCILED","slot":ss,"checks":checks,"steps":rows,
            "expectedFinal":expected,"nativeFinal":final,"residuals":{key:final[key]-expected[key] for key in final},
            "knownEconomicsExact":ok,"buybackCandidateExact":ok,
            "nativeFeeReportedRaw":v.get("fee"),"allTransactionCostsVerified":False,
            "eventLayoutFullyDecoded":all(x["layout"]["opaqueTailHex"] is None for x in rows)}
def source(path):
    old=json.loads(path.read_text())
    if old["phase"]!="RUST.4-FULL-B.3U" or old["manifestSha256"]!=MANIFEST or old["checkpointHash"]!=CHECKPOINT or old["knownEconomicsExactCases"]!=1:raise ValueError("wrong B.3U report")
    if a.digest(a.h.stable([x["witness"] for x in old["results"]]))!=MANIFEST:raise ValueError("source manifest mismatch")
    rows=[x for x in old["results"] if x["status"]=="MATCHED_STATE_KNOWN_FIELDS_ONLY"]
    if len(rows)!=1:raise ValueError("wrong successful case")
    x=rows[0];w=x["witness"];t=s.template(x["rawTemplateTransaction"],w)
    if t is None or w["pool"]!=POOL or w["quoteMint"]!=m.USDC or w["side"]!="buy":raise ValueError("wrong template")
    if t["instruction"]=="buy_exact_quote_in_v2":
        if s.SCHEMA["instructions"][t["instruction"]]["accounts"]!=s.SCHEMA["instructions"]["buy_v2"]["accounts"]:raise ValueError("role mismatch")
        t=t|{"instruction":"buy_v2"}
    if t!=x["template"]:raise ValueError("template changed")
    extra=[] if m.FEE in t["roles"].values() else [m.FEE]
    pre=s.context(t,x["rawPreAccounts"],extra)
    # Reproduce every check from the successful single native simulation.
    prior=s.compare(t,pre,x["rawSimulation"],x["prediction"])
    if a.h.stable(prior)!=a.h.stable(x["verification"]):raise ValueError("single swap evidence did not reproduce")
    pl=plan(t,pre,1)
    if pl["steps"][0]["prediction"]["buybackRaw"]!=int(prior["observedBuybackRaw"]):raise ValueError("buyback candidate failed previous development case")
    return old,w,t,extra,pl
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--swap-report",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    old,w,t,extra,previous=source(args.swap_report)
    with a.h.readonly(args.directory) as db:
        if a.h.checkpoint(db,old["projectionCursor"])!=CHECKPOINT:raise ValueError("source checkpoint changed")
    results=[];requests=0;stop=None
    secret=a.rpc.rpc.env_key(args.env) if args.execute else None
    for size in SIZES:
        entry={"sizeTokens":size,"status":"PLAN_ONLY"};results.append(entry)
        if not args.execute or stop:continue
        requests+=1;status,raw=m.rpc(secret,list(t["roles"].values())+extra,w["slot"],requests);entry["status"]=status
        if status in s.STOP:stop=status
        if status!="SUCCESS":continue
        entry["rawPreAccounts"]=raw
        try:
            pre=s.context(t,raw,extra);pl=plan(t,pre,size);encoded=wire(t,pl["steps"]);entry["prediction"]=pl
        except (ValueError,KeyError,TypeError,AttributeError,OverflowError) as e:entry["status"]="PRECONDITION_UNAVAILABLE";entry["reason"]=str(e);continue
        requests+=1;entry["simulationAttempted"]=True
        status,sim=s.simulate(secret,encoded,s.post_keys(t),pre[0],requests);entry["status"]=status
        if status in s.STOP:stop=status
        if status!="SUCCESS":
            if isinstance(sim,dict) and "rpcError" in sim:entry["rpcError"]=sim["rpcError"]
            continue
        entry["rawSimulation"]=sim;entry["verification"]=compare(t,pre,sim,pl);entry["status"]=entry["verification"]["status"]
    out={"phase":"RUST.4-FULL-B.4","sourceReportSha256":a.digest(args.swap_report.read_bytes()),"sourceSingleSwapReproduced":True,
         "historicalBuybackCandidateRaw":previous["steps"][0]["prediction"]["buybackRaw"],"pool":POOL,
         "sizesTokens":list(SIZES),"counts":dict(collections.Counter(x["status"] for x in results)),
         "simulationAttempts":sum(x.get("simulationAttempted",False) for x in results),
         "roundTripsExact":sum(x.get("verification",{}).get("knownEconomicsExact",False) for x in results),
         "rpcRequests":requests,"rpcStopped":stop,"results":results,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Fixed two-step unsigned simulations, no private keys or transaction submission; public template user only.",
                        "Buyback floor(protocol fee * config bps / 10000) is a predeclared candidate; no observed amount feeds predictions.",
                        "Same-slot prestate and unchanged configuration required; event suffix remains opaque. No all-in cost, independent holdout or other-pool coverage claim."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"results":[{k:v for k,v in x.items() if k not in ("rawPreAccounts","rawSimulation")} for x in results],"report":str(args.output)},indent=2))
if __name__=="__main__":main()
