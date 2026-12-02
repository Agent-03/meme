#!/usr/bin/env python3
"""C.4 native ordinary Pump curve V3 buy/sell simulation, disjoint cohort.
A zero signature and blockhash are used for simulation only.
"""
import argparse
import category4_c12_support as closeout
from category4_c14_lifecycle import historical_user_identity
import base64
import collections
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import sys
import time
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
e=load("independent","category4-independent-economics-v2.py")
l=e.l;s=e.s;m=e.m;n=e.n;h=e.h;a=e.a;g=e.g
forensic=load("curve_events","rust7m-forensics.py")
SCHEMA=json.loads((HERE.parent/"rust/decoder/category4-curve-schema.json").read_text())
ROLES=SCHEMA["instructions"]["buy_v3"]["accounts"]
ZERO=s.SYSTEM
TRADE=hashlib.sha256(b"event:TradeEvent").digest()[:8]
SIZES=(1,100)
PER_QUOTE=2
CAP=72
SCAN_RECEIPTS=3000000
BATCH_RECEIPTS=100000
MAX_PREFLIGHT=16
BUY_LABELS={"buy_v3","buy_exact_quote_in_v3","buy","buy_exact_quote_in","buy_exact_sol_in"}
SELL_LABELS={"sell","sell_v3"}
MAX=2**64-1

def config(account,name):
    raw=m.raw_account(account,m.PUMP);r=m.Reader(raw)
    if r.take(8)!=bytes(SCHEMA["accounts"][name]):raise ValueError("curve account discriminator")
    f={k:r.read(t) for k,t in SCHEMA["types"][name]}
    if any(raw[r.i:]):raise ValueError("opaque nonzero account tail")
    return f
def ceiling(n,d):return (n+d-1)//d
def advance(st,amount,buy,supply,tiers,bb_bps):
    x,y,rb,rq,p,c=map(st.__getitem__,("virtualBase","virtualQuote","realBase","realQuote","protocol","creator"))
    if not all(type(v)==int and 0<=v<=MAX for v in (x,y,rb,rq,p,c,amount,supply)) or min(x,y,amount,supply)<=0:raise ValueError("invalid curve state")
    if buy and (amount>=x or amount>=rb):raise ValueError("migration/emptying curve excluded")
    gross=ceiling(y*amount,x-amount) if buy else y*amount//(x+amount)
    if gross<=0 or not buy and gross>rq:raise ValueError("curve reserve cap")
    tier=g.tier(tiers,y*supply//x);fees=tier["fees"]
    if fees["lp_fee_bps"]!=0:raise ValueError("unexpected curve LP rate")
    pr,cr=(fees[k] for k in ("protocol_fee_bps","creator_fee_bps"))
    pf,cf=ceiling(gross*pr,10000),ceiling(gross*cr,10000)
    bb=pf*bb_bps//10000
    payment=gross+pf+cf if buy else gross-pf-cf
    if not 0<payment<=MAX or not 0<=bb<=pf:raise ValueError("invalid payment")
    sign=1 if buy else -1
    end=dict(st)
    for k,delta in (("virtualBase",-sign*amount),("virtualQuote",sign*gross),("realBase",-sign*amount),("realQuote",sign*gross),("protocol",pf-bb),("creator",cf),
                    ("baseVault",-sign*amount),("quoteVault",sign*payment-bb),("userBase",sign*amount),("userQuote",-sign*payment),("recipient",bb)):
        end[k]+=delta
    if any(not 0<=v<=MAX for v in end.values()) or end["protocol"]+end["creator"]>end["quoteVault"]:raise ValueError("curve balance bounds")
    return {"side":"buy" if buy else "sell","pre":st,"post":end,"base":amount,"gross":gross,"payment":payment,"protocolFee":pf,"creatorFee":cf,"buyback":bb,
            "rates":[pr,cr],"tierThreshold":tier["market_cap_lamports_threshold"]}
def inventory(directory,plan,excluded,quote_mint,limit=8):
    lo,hi,minimum=plan["afterExclusive"],plan["throughInclusive"],plan["minimumExclusiveSlot"]
    out=[];seen=set(excluded);groups=collections.Counter()
    with h.readonly(directory) as db:
        if h.checkpoint(db,lo)!=plan["afterHash"] or db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<hi:raise ValueError("quote cohort unavailable")
        checkpoint=h.checkpoint(db,hi)
        rows=db.execute("""SELECT t.key,e.signature,t.slot,t.receipt_id,e.body,t.mint,t.pair,t.quote_symbol
            FROM trade t JOIN event e ON e.key=t.key WHERE t.receipt_id>? AND t.receipt_id<=? AND t.slot>?
            AND t.price_kind='CURVE_RESERVE_MARK' AND t.side='buy' AND t.quote_symbol='USDC'
            ORDER BY t.receipt_id,t.ordinal,t.key LIMIT 200001""",(lo,hi,minimum))
        for i,(key,sig,slot,rid,body,mint,curve,quote) in enumerate(rows):
            if i>=200000:raise ValueError("supplement candidate inventory limit")
            b=json.loads(body);f=b["fields"];q=m.SOL if quote=="SOL" else m.USDC
            if q!=quote_mint or mint in seen or len(n.decode(sig))!=64 or f.get("mayhem_mode") is not False or f.get("ix_name") not in BUY_LABELS or f.get("quote_transfer_fee")!="0" or f.get("block0_fee")!="0" or f.get("fee_recipient")!=ZERO:continue
            if m.pda(m.PUMP,b"bonding-curve",n.decode(mint))!=curve or f.get("mint")!=mint or f.get("quote_mint") not in ((ZERO,m.SOL) if q==m.SOL else (m.USDC,)):continue
            if b.get("admission",{}).get("retrospectiveRepair"):continue
            try:
                payload=bytes.fromhex(b["payload"])
                if forensic.decode_trade(payload)!=f:continue
            except (ValueError,KeyError,TypeError):continue
            seen.add(mint);groups[q]+=1
            out.append({"key":key,"signature":sig,"slot":slot,"receipt":rid,"mint":mint,"curve":curve,"quoteMint":q,"fields":f,"payload":payload.hex()})
            if len(out)==limit:break
    return {"checkpointHash":checkpoint,"candidates":out,"selectionCounts":dict(groups)}
def template(tx,w):
    if not a.rpc.identity(tx,w["signature"],w["slot"]):return None
    top=tx["transaction"]["message"]["instructions"];groups=tx["meta"].get("innerInstructions")
    if not isinstance(groups,list):return None
    found=[];seen=set()
    for group in groups:
        i=group.get("index")
        if type(i)!=int or not 0<=i<len(top) or i in seen:return None
        seen.add(i);stack=[top[i]]
        for j,ix in enumerate(group["instructions"]):
            height=ix.get("stackHeight")
            if type(height)!=int or not 2<=height<=len(stack)+1:return None
            stack=stack[:height-1]
            if ix.get("programId")==m.PUMP and n.decode(ix.get("data"))==n.CPI+bytes.fromhex(w["payload"]):
                p=stack[-1];raw=n.decode(p.get("data"))
                # Event labels are semantic names, not instruction discriminators.
                names=[name for name in ("buy_v3","buy_exact_quote_in_v3") if raw.startswith(bytes(SCHEMA["instructions"][name]["discriminator"]))]
                if p.get("programId")!=m.PUMP or len(names)!=1 or len(raw) not in (24,25):return None
                acc=p.get("accounts")
                if not isinstance(acc,list) or len(acc)!=len(ROLES) or len(set(acc))!=len(acc) or not all(a.key(v) for v in acc):return None
                found.append((dict(zip((r["name"] for r in ROLES),acc)),(i,j)))
            stack.append(ix)
    if len(found)!=1:return None
    k,event_position=found[0]
    if (k["base_mint"],k["quote_mint"],k["bonding_curve"],k["user"])!=(w["mint"],w["quoteMint"],w["curve"],w["fields"]["user"]):return None
    if any(r["address"] and k[r["name"]]!=r["address"] for r in ROLES):return None
    if k["global"]!=m.pda(m.PUMP,b"global") or k["fee_config"]!=m.pda(m.FEE,b"fee_config",n.decode(m.PUMP)) or k["event_authority"]!=m.pda(m.PUMP,b"__event_authority"):return None
    for side in ("base","quote"):
        for owner,role in ((k["bonding_curve"],"associated_"+side+"_bonding_curve"),(k["user"],"associated_"+side+"_user")):
            if k[role]!=l.ata(owner,k[side+"_token_program"],k[side+"_mint"]):
                # A historical non-ATA user account is admissible only with
                # native pre/post mint, owner and token program evidence.
                # Curve-owned vaults must still be canonical ATAs.
                if role!="associated_"+side+"_user" or not historical_user_identity(tx,n.flatten(tx),k[role],k[side+"_mint"],owner,k[side+"_token_program"],event_position):return None
    if k["user_volume_accumulator"]!=m.pda(m.PUMP,b"user_volume_accumulator",n.decode(k["user"])):return None
    k["user"]=e.PAYER
    for side in ("base","quote"):k["associated_"+side+"_user"]=l.ata(e.PAYER,k[side+"_token_program"],k[side+"_mint"])
    k["user_volume_accumulator"]=m.pda(m.PUMP,b"user_volume_accumulator",n.decode(e.PAYER))
    return k
def capture(k,raw,keys,minimum):
    slot=raw["context"]["slot"];vals=raw["value"]
    if type(slot)!=int or slot<minimum or len(vals)!=len(keys):raise ValueError("capture context")
    by=dict(zip(keys,vals));q=k["quote_mint"];sol=q==m.SOL
    f=config(by[k["bonding_curve"]],"BondingCurve");gl=config(by[k["global"]],"Global")
    if f["quote_mint"]!=(ZERO if sol else q) or any(f[z] for z in ("complete","is_mayhem_mode","is_cashback_coin","is_holder_reward","can_edit_creator_fee","creator_fee_bps")) or f["creator"]==ZERO:raise ValueError("curve outside supported ordinary v3 mode")
    if not 0<=gl["buyback_basis_points"]<=10000:raise ValueError("buyback bounds")
    bm=m.mint(by[k["base_mint"]]);qm=m.mint(by[k["quote_mint"]])
    if bm["decimals"]!=6 or qm["decimals"]!=(9 if sol else 6) or bm["ownerProgram"]!=k["base_token_program"] or qm["ownerProgram"]!=k["quote_token_program"]:raise ValueError("mint identity/decimals")
    # Ordinary non-mayhem curve nominal supply is the documented 1B.
    # A noninflatable mint may have lower live supply. Keep both values,
    # never infer a burn history or silently substitute live market cap.
    actual=int(bm["supplyRaw"]);nominal=f["token_total_supply"]
    if nominal!=10**15 or not 0<actual<=nominal or bm["mintAuthorityPresent"] or bm["freezeAuthorityPresent"]:raise ValueError("unsupported supply/authority state")
    if f["real_token_reserves"]>actual:raise ValueError("real reserves exceed mint supply")
    def token(role,side,owner):
        v=m.vault(by[k[role]],k[side+"_mint"],owner);mint=bm if side=="base" else qm
        if v["ownerProgram"]!=k[side+"_token_program"] or not s.account_screen(v,mint,False,side=="quote"):raise ValueError("token extension/authority: "+role)
        return int(v["amountRaw"])
    b=token("associated_base_bonding_curve","base",k["bonding_curve"])
    if not f["real_token_reserves"]<=b<=actual:raise ValueError("base reserve cap")
    setup=[]
    if by[k["associated_base_user"]] is None:
        setup=[{"program":s.ATA_PROGRAM,"accounts":[k["user"],k["associated_base_user"],k["user"],k["base_mint"],s.SYSTEM,k["base_token_program"]],"data":"01"}];ub=0
    else:ub=token("associated_base_user","base",k["user"])
    payer=by[k["user"]]
    if m.raw_account(payer,s.SYSTEM)!=b"" or l.lamports(payer)<50_000_000:raise ValueError("payer unavailable")
    if sol:
        recipient=by[k["buyback_fee_recipient"]]
        if k["buyback_fee_recipient"] not in gl["buyback_fee_recipients"] or not isinstance(recipient,dict) or recipient.get("executable") is not False or recipient.get("owner") not in (s.SYSTEM,m.FEE):raise ValueError("SOL buyback recipient")
        m.raw_account(recipient,recipient["owner"])
        qv=l.lamports(by[k["bonding_curve"]]);uq=l.lamports(payer);rec=l.lamports(by[k["buyback_fee_recipient"]])
    else:
        qv=token("associated_quote_bonding_curve","quote",k["bonding_curve"])
        uq=token("associated_quote_user","quote",k["user"])
        wallets=[w for w in gl["buyback_fee_recipients"] if l.ata(w,k["quote_token_program"],q)==k["buyback_fee_recipient"]]
        if len(wallets)!=1:raise ValueError("USDC buyback ATA")
        rec=token("buyback_fee_recipient","quote",wallets[0])
    if qv<f["real_quote_reserves"]+f["protocol_fees"]+f["creator_fee"]:raise ValueError("quote reserve and liabilities exceed vault")
    st=dict(zip(("virtualBase","virtualQuote","realBase","realQuote","protocol","creator","baseVault","quoteVault","userBase","userQuote","recipient"),
        (f["virtual_token_reserves"],f["virtual_quote_reserves"],f["real_token_reserves"],f["real_quote_reserves"],f["protocol_fees"],f["creator_fee"],b,qv,ub,uq,rec)))
    fee=m.config(by[k["fee_config"]],"FeeConfig",m.FEE)["fields"]
    return slot,by,f,gl,st,fee["fee_tiers" if sol else "stable_fee_tiers"],setup
def plan(k,pre,size):
    slot,by,f,gl,st,tiers,setup=pre;amount=size*10**6
    if amount>st["realBase"]//10000:raise ValueError("size bound")
    buy=advance(st,amount,True,f["token_total_supply"],tiers,gl["buyback_basis_points"])
    if buy["payment"]>(10_000_000 if k["quote_mint"]==m.SOL else 1_000_000) or buy["payment"]>st["userQuote"]:raise ValueError("quote budget")
    sell=advance(buy["post"],amount,False,f["token_total_supply"],tiers,gl["buyback_basis_points"])
    return [buy,sell]
def message(k,setup,steps,negative=False):
    writable=[k[x["name"]] for x in ROLES if x["writable"] and not x["signer"]]
    ro=[k[x["name"]] for x in ROLES if not x["writable"]]
    if setup:ro.append(s.ATA_PROGRAM)
    keys=[k["user"]]+writable+ro
    if len(keys)!=len(set(keys)):raise ValueError("duplicate message role")
    ins=list(setup)
    for name,p in zip(("buy_v3","sell_v3"),steps):
        limit=p["payment"]-(1 if negative and name=="buy_v3" else 0)
        raw=bytes(SCHEMA["instructions"][name]["discriminator"])+struct.pack("<QQ",p["base"],limit)
        ins.append({"program":m.PUMP,"accounts":[k[z["name"]] for z in ROLES],"data":raw.hex()})
    msg=bytes([1,0,len(ro)])+g.shortvec(len(keys))+b"".join(n.decode(x) for x in keys)+bytes(32)+g.shortvec(len(ins))
    for ix in ins:
        raw=bytes.fromhex(ix["data"]);msg+=bytes([keys.index(ix["program"])])+g.shortvec(len(ix["accounts"]))+bytes(keys.index(x) for x in ix["accounts"])+g.shortvec(len(raw))+raw
    wire=bytes([1])+bytes(64)+msg
    if len(wire)>1232:raise ValueError("packet bound")
    return base64.b64encode(wire).decode(),keys,ins
def events(v,keys,ins):
    logs=v.get("logs");groups=v.get("innerInstructions")
    if not isinstance(logs,list) or not isinstance(groups,list):return None
    stack=[];roots=[];by_log=collections.defaultdict(list)
    for line in logs:
        if not isinstance(line,str) or "log truncated" in line.lower():return None
        if line.startswith("Program ") and " invoke [" in line:
            p=line.split()[1]
            if not stack:roots.append(p)
            stack.append(p)
        elif line.startswith("Program ") and line.endswith(" success"):
            if not stack or stack.pop()!=line.split()[1]:return None
        elif line.startswith("Program ") and " failed:" in line:return None
        elif line.startswith("Program data: ") and stack and stack[-1]==m.PUMP:
            raw=base64.b64decode(line[14:],validate=True)
            if raw.startswith(TRADE):by_log[len(roots)-1].append(raw)
    if stack or roots!=[x["program"] for x in ins]:return None
    out=[]
    for i in range(len(ins)-2,len(ins)):
        matches=[x for x in groups if x.get("index")==i]
        if len(matches)!=1:return None
        found=[]
        for ix in matches[0]["instructions"]:
            program=ix.get("programId")
            if "programIdIndex" in ix:program=keys[ix["programIdIndex"]]
            raw=n.decode(ix.get("data"))
            if program==m.PUMP and ix.get("stackHeight")==2 and raw.startswith(n.CPI+TRADE):found.append(raw[8:])
        if len(found)!=1 or found!=by_log[i]:return None
        out.append(forensic.decode_trade(found[0]))
    return out
def verify(k,pre,steps,keys,ins,postkeys,sim):
    slot,by,f,gl,st,tiers,setup=pre;v=sim["value"]
    if v.get("err") is not None or sim["context"]["slot"]!=slot:return {"status":"UNMATCHED_BANK_OR_REJECTED","error":v.get("err")}
    es=events(v,keys,ins)
    if es is None:return {"status":"CPI_LOG_SCOPE_UNAVAILABLE"}
    checks={};sol=k["quote_mint"]==m.SOL
    for i,(p,event) in enumerate(zip(steps,es)):
        final=p["post"]
        expected={"mint":k["base_mint"],"user":k["user"],"is_buy":p["side"]=="buy","fee_recipient":ZERO,
            "creator":f["creator"],"mayhem_mode":False,"token_amount":str(p["base"]),"quote_amount":str(p["gross"]),"fee":str(p["protocolFee"]),
            "creator_fee":str(p["creatorFee"]),"buyback_fee":str(p["buyback"]),"fee_basis_points":str(p["rates"][0]),"creator_fee_basis_points":str(p["rates"][1]),
            "creator_fee_unclaimed":str(final["creator"]),"virtual_token_reserves":str(final["virtualBase"]),"virtual_quote_reserves":str(final["virtualQuote"]),
            "real_token_reserves":str(final["realBase"]),"real_quote_reserves":str(final["realQuote"]),"quote_transfer_fee":"0","block0_fee":"0","cashback":"0","holder_rewards":"0"}
        checks["event:"+str(i)]=event.get("ix_name") in ({"buy","buy_v3"} if p["side"]=="buy" else SELL_LABELS) and all(event.get(z)==val for z,val in expected.items()) and event.get("quote_mint") in ((ZERO,m.SOL) if sol else (m.USDC,))
    if len(v["accounts"])!=len(postkeys):return {"status":"POST_ACCOUNTS_UNAVAILABLE"}
    after=dict(zip(postkeys,v["accounts"]));end=steps[-1]["post"]
    pf=config(after[k["bonding_curve"]],"BondingCurve")
    actual={z:pf[j] for z,j in (("virtualBase","virtual_token_reserves"),("virtualQuote","virtual_quote_reserves"),("realBase","real_token_reserves"),("realQuote","real_quote_reserves"),("protocol","protocol_fees"),("creator","creator_fee"))}
    checks["curveFieldsExact"]=all(actual[z]==end[z] for z in actual) and not pf["complete"] and all(pf[z]==f[z] for z in ("creator","quote_mint","token_total_supply"))
    for role,z,owner,side in (("associated_base_bonding_curve","baseVault",k["bonding_curve"],"base"),("associated_base_user","userBase",k["user"],"base")):
        vv=m.vault(after[k[role]],k[side+"_mint"],owner);checks[z]=int(vv["amountRaw"])==end[z]
    writable=[x["name"] for x in ROLES if x["writable"]]
    delta={role:l.lamports(after[k[role]])-l.lamports(by[k[role]]) for role in writable}
    fee=v.get("fee");checks["lamportConservation"]=type(fee)==int and sum(delta.values())==-fee
    lock=dict(delta)
    if sol:
        rec0=by[k["buyback_fee_recipient"]];rec1=after[k["buyback_fee_recipient"]]
        checks["buybackRecipientIdentityUnchanged"]=rec1.get("owner")==rec0["owner"] and rec1.get("executable") is False and m.raw_account(rec1)==m.raw_account(rec0)
        for role,z in (("bonding_curve","quoteVault"),("user","userQuote"),("buyback_fee_recipient","recipient")):lock[role]-=end[z]-st[z]
    else:
        wallets=[w for w in gl["buyback_fee_recipients"] if l.ata(w,k["quote_token_program"],m.USDC)==k["buyback_fee_recipient"]]
        for role,z,owner in (("associated_quote_bonding_curve","quoteVault",k["bonding_curve"]),("associated_quote_user","userQuote",k["user"]),("buyback_fee_recipient","recipient",wallets[0])):
            vv=m.vault(after[k[role]],m.USDC,owner);checks[z]=int(vv["amountRaw"])==end[z]
    checks["configBytesUnchanged"]=all(m.raw_account(after[k[z]])==m.raw_account(by[k[z]]) for z in ("global","fee_config","base_mint","quote_mint"))
    allowed={"bonding_curve","associated_base_user","user_volume_accumulator"}
    rent={role:value for role,value in lock.items() if role!="user" and value}
    checks["fundingAllocation"]=all(role in allowed and value>=0 for role,value in rent.items())
    checks["payerOutflow"]=type(fee)==int and lock["user"]==-fee-sum(rent.values())
    return {"status":"MATCHED_CURVE_AND_LEDGER" if all(checks.values()) else "CURVE_OR_LEDGER_UNRECONCILED","checks":checks,"events":es,"curveActual":actual,
        "fee":fee,"lamportDeltas":delta,"accountFundingLamports":rent,"netQuoteRaw":end["userQuote"]-st["userQuote"],"scope":"ordinary retained v3 only"}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--qualification",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True);p.add_argument("--original",type=Path,required=True);p.add_argument("--root",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");p.add_argument("--resume",type=Path,required=True);args=p.parse_args()
    if args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    plan0=h.read_json(args.qualification/"plan.json")
    from types import SimpleNamespace
    if plan0["phase"]!="RUST.4-FULL-C.7-PLAN" or plan0["frozenArtifacts"]!=closeout.fingerprint(e.q,SimpleNamespace(binary=HERE.parent/"target/release/meme-fee-holdout",native_binary=HERE.parent/"target/release/meme-category4-evidence")):raise ValueError("plan changed")
    args.root.mkdir(parents=True,exist_ok=False)
    mp=args.root/"manifest.json"
    original_manifest,original,original_sha=closeout.load_original(h,args.qualification,args.original,"curve")
    prior=h.read_json(args.prior/"report.json");manifest=h.read_json(args.prior/"manifest.json")
    preflight_old=h.read_json(args.prior/"preflight.json");old_plan=h.read_json(args.prior/"target-plan.json")
    prior_sha=a.digest((args.prior/"report.json").read_bytes());prior_manifest_sha=a.digest((args.prior/"manifest.json").read_bytes())
    if prior.get("phase")!="RUST.4-FULL-C.4R-C16" or prior.get("originalReportSha256")!=original_sha or prior.get("manifestSha256")!=prior_manifest_sha:raise ValueError("wrong C16 report")
    if manifest.get("phase")!="RUST.4-FULL-C.4R-C16-PLAN" or manifest.get("originalManifestSha256")!=a.digest((args.original/"manifest.json").read_bytes()) or manifest.get("planSha256")!=a.digest((args.qualification/"plan.json").read_bytes()) or manifest.get("preflightSha256")!=a.digest((args.prior/"preflight.json").read_bytes()) or manifest.get("targetPlanSha256")!=a.digest((args.prior/"target-plan.json").read_bytes()) or preflight_old["targetPlanSha256"]!=manifest["targetPlanSha256"]:raise ValueError("wrong C16 provenance")
    if prior.get("newSupplementSelected") or manifest.get("separateSupplement") is not None or preflight_old.get("selected") is not None:raise ValueError("C16 already selected")
    original_members=original_manifest["candidates"];fixed_members=manifest["candidates"]
    if len(fixed_members)!=4 or fixed_members[:len(original_members)]!=original_members or [x["witness"] for x in prior["results"]]!=fixed_members:raise ValueError("C16 membership changed")
    blocked=[x for x in prior["results"] if len(x["cases"])==2 and all(z.get("status")=="PRECONDITION_UNAVAILABLE" and z.get("reason")=="curve outside supported ordinary v3 mode" for z in x["cases"])]
    if len(blocked)!=1 or blocked[0]["witness"] in original_members:raise ValueError("unexpected blocked member")
    blocked_witness=blocked[0]["witness"]
    for entry in prior["results"]:
        if entry["witness"]==blocked_witness:continue
        if len(entry["cases"])!=2 or {z["size"] for z in entry["cases"]}!=set(SIZES) or not all(z.get("knownScopeExact") is True for z in entry["cases"]):raise ValueError("prior exact cases not preserved")
    rows=preflight_old["results"]
    if len(rows)!=1 or rows[0].get("reason")!="supply disagreement":raise ValueError("unexpected prior preflight")
    old=rows[0];w=old["witness"]
    if w["mint"]!="FG2VZWr5wp7QrMGfaPEsgtBC8rUZ1ohYM3APgWXzpump" or w["quoteMint"]!=m.USDC or w["mint"] in {x["mint"] for x in fixed_members}:raise ValueError("wrong candidate")
    found=[]
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,plan0["throughInclusive"])!=original_manifest["checkpointHash"]:raise ValueError("original checkpoint changed")
        for batch in preflight_old["batches"]:
            path=args.prior/batch["path"]
            if path.parent!=args.prior or a.digest(path.read_bytes())!=batch["sha256"]:raise ValueError("batch provenance")
            saved=h.read_json(path);bounds=saved["range"]
            if h.checkpoint(db,bounds["afterExclusive"])!=bounds["afterHash"] or h.checkpoint(db,bounds["throughInclusive"])!=saved["checkpointHash"]:raise ValueError("batch checkpoint changed")
            if w in saved["candidates"]:found.append(bounds)
    if len(found)!=1 or not found[0]["afterExclusive"]<w["receipt"]<=found[0]["throughInclusive"] or w["slot"]<=found[0]["minimumExclusiveSlot"]:raise ValueError("candidate outside frozen cohort")
    selected_tx=old["rawTemplateTransaction"];k=template(selected_tx,w)
    if k is None:raise ValueError("retained native template unavailable")
    historical=old["rawPreAccounts"];historical_by=dict(zip(k.values(),historical["value"]))
    nominal=config(historical_by[k["bonding_curve"]],"BondingCurve")["token_total_supply"]
    actual=int(m.mint(historical_by[k["base_mint"]])["supplyRaw"])
    frozen={"phase":"RUST.4-FULL-C.4R-C19-SYNC-PLAN","priorReportSha256":prior_sha,"priorManifestSha256":prior_manifest_sha,"candidate":w,"historicalNominalSupply":nominal,"historicalMintSupply":actual,"historicalSupplyDifference":nominal-actual,
        "rule":"ordinary non-mayhem nominal 1B; positive actual supply <= nominal, no mint/freeze authority, real reserves <= vault <= actual; native events and fee getter must independently agree; no replacement"}
    # Bind the last failed same-witness run. Never discard its attempts.
    last=h.read_json(args.resume/"report.json");last_manifest=h.read_json(args.resume/"manifest.json")
    last_sha=a.digest((args.resume/"report.json").read_bytes());last_manifest_sha=a.digest((args.resume/"manifest.json").read_bytes())
    if last.get("phase")!="RUST.4-FULL-C.4R-C18" or last.get("manifestSha256")!=last_manifest_sha or last.get("priorReportSha256")!=prior_sha or last.get("originalReportSha256")!=original_sha:raise ValueError("C18 report provenance")
    if last_manifest.get("phase")!="RUST.4-FULL-C.4R-C18-PLAN" or last_manifest.get("priorManifestSha256")!=prior_manifest_sha or last_manifest.get("targetPlanSha256")!=a.digest((args.resume/"target-plan.json").read_bytes()) or last_manifest["candidates"]!=fixed_members+[w] or [x["witness"] for x in last["results"]]!=last_manifest["candidates"]:raise ValueError("C18 manifest provenance")
    if last_manifest.get("separateSupplement")!=w:raise ValueError("C18 fixed witness changed")
    last_entry=closeout.entry_for(last,w)
    if len(last_entry["cases"])!=2 or {z["size"] for z in last_entry["cases"]}!=set(SIZES):raise ValueError("C18 cases missing")
    for z in last_entry["cases"]:
        if z.get("knownScopeExact") is not True and not closeout.retryable(z):raise ValueError("C18 failure is not a synchronization failure")
    for entry in last["results"]:
        if entry["witness"]==w or entry["witness"]==blocked_witness:continue
        if len(entry["cases"])!=2 or not all(z.get("knownScopeExact") is True for z in entry["cases"]):raise ValueError("C18 exact cases missing")
    frozen.update(resumeReportSha256=last_sha,resumeManifestSha256=last_manifest_sha,simulationScheduling="one capture, two concurrent simulation requests, same slot mandatory",maxAttemptsPerCase=6,rpcCap=CAP)
    h.write_json(args.root/"target-plan.json",frozen)
    print(json.dumps({k:v for k,v in frozen.items() if k!="candidate"}|{"mint":w["mint"]},indent=2))
    if not args.execute:return 0
    op=args.root/"report.json"
    if op.exists():raise ValueError("preserve first result")
    secret=a.rpc.rpc.env_key(args.env);requests=0;stop=None;results=[]
    def call(fn,*params):
        nonlocal requests,stop
        if stop or requests>=CAP:return "NOT_ATTEMPTED",None
        requests+=1;status,value=fn(secret,*params,requests)
        if status in s.STOP:stop=status
        return status,value
    def pair(positive,negative,postkeys,slot):
        nonlocal requests,stop
        if stop or requests+2>CAP:return ("NOT_ATTEMPTED",None),("NOT_ATTEMPTED",None)
        i=requests+1;requests+=2
        # Reserve both request IDs synchronously; only the two already
        # authorized in-flight reads may finish after a provider stop.
        with ThreadPoolExecutor(max_workers=2) as pool:
            p=pool.submit(s.simulate,secret,positive,postkeys,slot,i)
            n0=pool.submit(s.simulate,secret,negative,[],slot,i+1)
            pp,nn=p.result(),n0.result()
        for status,_ in (pp,nn):
            if status in s.STOP and not stop:stop=status
        return pp,nn
    # Reuse the exact previously frozen witness, not another candidate.
    selected=w;search_status="FIXED_C16_SUPPLY_CANDIDATE";scan=prior["scannedThrough"];preflight=[old]
    manifest=manifest|{"phase":"RUST.4-FULL-C.4R-C19-PLAN","priorManifestSha256":last_manifest_sha,"targetPlanSha256":a.digest((args.root/"target-plan.json").read_bytes()),"candidates":fixed_members+[selected],"separateSupplement":selected}
    h.write_json(mp,manifest)
    for w in manifest["candidates"]:
        entry={"witness":w,"status":"NOT_ATTEMPTED","cases":[]};results.append(entry)
        old_entry=closeout.entry_for(last,w)
        if old_entry and (w==blocked_witness or all(z.get("knownScopeExact") is True for z in old_entry["cases"]) and len(old_entry["cases"])==len(SIZES)):
            results[-1]=old_entry|{"cases":[z|{"reusedFromPriorReport":True} for z in old_entry["cases"]],"entryReused":True};continue
        original_entry=closeout.entry_for(original,w)
        tx=selected_tx if w==selected else closeout.saved_template(a.rpc.identity,w,old_entry,original_entry)
        if tx is not None:
            status="SUCCESS";entry["templateReused"]=True
        else:
            status,tx=call(a.rpc.rpc.fetch,w["signature"])
        entry["status"]=status
        if status!="SUCCESS":
            entry["cases"]=[z|{"reusedFromPriorReport":True} for z in (old_entry or {}).get("cases",[])]
            continue
        entry["rawTemplateTransaction"]=tx;k=template(tx,w)
        if k is None:entry["status"]="TEMPLATE_UNAVAILABLE";continue
        entry["roles"]=k;keys=list(k.values())
        for size in SIZES:
            old_case=next((x for x in (old_entry or {}).get("cases",[]) if x["size"]==size),None)
            if old_case and (stop or not closeout.can_resume(old_case,last)):
                entry["cases"].append(old_case|{"reusedFromPriorReport":True})
                continue
            if stop:
                entry["cases"].append({"size":size,"status":"NOT_ATTEMPTED","reason":"PROVIDER_STOPPED"})
                continue
            attempts=[]
            for attempt in range(6):
                if attempts and (stop or not closeout.retryable(attempts[-1])):break
                closeout.pace()
                z={"size":size,"status":"NOT_ATTEMPTED","attempt":attempt+1}
                attempts.append(z)
                status,raw=call(m.rpc,keys,w["slot"]);z["status"]=status
                if status!="SUCCESS":continue
                z["rawPreAccounts"]=raw
                try:
                    pre=capture(k,raw,keys,w["slot"]);steps=plan(k,pre,size);encoded,mkeys,ins=message(k,pre[-1],steps)
                    neg,_,nix=message(k,pre[-1],steps,True)
                    live=int(m.mint(pre[1][k["base_mint"]])["supplyRaw"]);nominal=pre[2]["token_total_supply"]
                    z["supplyEvidence"]={"nominal":nominal,"live":live,"difference":nominal-live,"tierComparison":[]}
                    for step in steps:
                        st=step["pre"];nomcap=st["virtualQuote"]*nominal//st["virtualBase"];livecap=st["virtualQuote"]*live//st["virtualBase"]
                        z["supplyEvidence"]["tierComparison"].append({"nominalCap":nomcap,"liveCap":livecap,"nominalFees":g.tier(pre[5],nomcap)["fees"],"liveFees":g.tier(pre[5],livecap)["fees"]})
                except (ValueError,TypeError,KeyError,AttributeError,OverflowError) as err:z["status"]="PRECONDITION_UNAVAILABLE";z["reason"]=str(err);continue
                z["prediction"]=steps;z["preSlot"]=pre[0]
                postkeys=[k[x["name"]] for x in ROLES if x["writable"]]+[k[x] for x in ("global","fee_config","base_mint","quote_mint")]
                (status,sim),(ng_status,ng)=pair(encoded,neg,postkeys,pre[0])
                z["status"]=status;z["negativeStatus"]=ng_status
                z["rawSimulation"]=sim;z["rawNegativeSimulation"]=ng
                z["negativeExact"]=ng_status=="SUCCESS" and ng.get("context",{}).get("slot")==pre[0] and ng.get("value",{}).get("err")=={"InstructionError":[len(nix)-2,{"Custom":6002}]}
                if status!="SUCCESS" or ng_status!="SUCCESS":
                    if status=="SUCCESS":z["status"]=ng_status
                    continue
                if closeout.retryable(z):z["status"]="UNMATCHED_BANK_OR_REJECTED";continue
                try:v=verify(k,pre,steps,mkeys,ins,postkeys,sim)
                except (ValueError,KeyError,TypeError,IndexError,AttributeError) as err:v={"status":"VERIFICATION_UNAVAILABLE","reason":str(err)}
                z["verification"]=v;z["status"]=v["status"]
                if v["status"]!="MATCHED_CURVE_AND_LEDGER" or closeout.retryable(z):continue
                z["rentChecks"]=[]
                for role,funding in v["accountFundingLamports"].items():
                    if pre[1][k[role]] is not None:z["rentChecks"].append({"role":role,"status":"EXISTING_TOPUP_UNVERIFIED"});continue
                    ac=dict(zip(postkeys,sim["value"]["accounts"]))[k[role]]
                    length=len(m.raw_account(ac));status,rent=call(e.rpc,"getMinimumBalanceForRentExemption",[length,{"commitment":"confirmed"}])
                    z["rentChecks"].append({"role":role,"size":length,"rent":rent,"funding":funding,"exact":status=="SUCCESS" and rent==funding})
                bh=sim["value"].get("replacementBlockhash");status="SUCCESS" if isinstance(bh,dict) and bh.get("blockhash") else "UNAVAILABLE"
                if status=="SUCCESS":bh={"value":bh}
                if status=="SUCCESS":
                    status,fr=call(e.rpc,"getFeeForMessage",[e.message_for_fee(encoded,bh["value"]["blockhash"]),{"commitment":"confirmed","minContextSlot":pre[0]}])
                    z["feeExact"]=status=="SUCCESS" and fr["value"]==v["fee"];z["rawFee"]=fr
                # Independently invoke the native fee getter for both pre-step tiers.
                z["feeGetters"]=[]
                for step in steps:
                    st=step["pre"];cap=st["virtualQuote"]*pre[2]["token_total_supply"]//st["virtualBase"]
                    expected=g.tier(pre[5],cap)["fees"]
                    fkeys=[k["user"],k["fee_config"],m.PUMP,m.FEE]
                    payload=g.GET_FEES+b"\x01"+cap.to_bytes(16,"little")+n.decode(k["quote_mint"])
                    msg=bytes([1,0,3])+g.shortvec(4)+b"".join(n.decode(x) for x in fkeys)+bytes(32)+bytes([1,3,2,1,2])+g.shortvec(len(payload))+payload
                    wire=base64.b64encode(bytes([1])+bytes(64)+msg).decode()
                    status,fr=call(s.simulate,wire,[k["fee_config"]],pre[0])
                    fp={"captureSlot":pre[0],"feeConfigAccount":pre[1][k["fee_config"]]}
                    z["feeGetters"].append({"status":status,"raw":fr,"verification":g.verify(fp,cap,expected,fr) if status=="SUCCESS" else None})
                z["programData"]={}
                status,pr=call(m.rpc,[m.PUMP,m.FEE],pre[0])
                if status=="SUCCESS":
                    for name,ac in zip(("pump","fee"),pr["value"]):
                        try:
                            addr=m.program(ac)["programDataAddress"]
                            status,pd=call(e.rpc,"getAccountInfo",[addr,{"encoding":"base64","commitment":"confirmed","minContextSlot":pre[0]}])
                            if status!="SUCCESS":raise ValueError(status)
                            z.setdefault("rawProgramData",{})[name]=pd
                            z["programData"][name]=e.program_data(pd,pre[0])|{"address":addr}
                        except (ValueError,TypeError,KeyError,IndexError) as err:z["programData"][name]={"reason":str(err)}
                program_ok=set(z["programData"])=={"pump","fee"} and all(v.get("deploymentSlot",2**64)<=pre[0] for v in z["programData"].values())
                getters_ok=len(z["feeGetters"])==2 and all((v["verification"] or {}).get("status")=="NATIVE_FEE_GETTER_EXACT" for v in z["feeGetters"])
                z["knownScopeExact"]=z["negativeExact"] and z.get("feeExact",False) and all(x.get("exact") is True for x in z["rentChecks"]) and program_ok and getters_ok

            entry["cases"].append(attempts[-1])
            entry.setdefault("attemptHistory",[]).append({"size":size,"attempts":attempts})
    cases=[z for x in results for z in x["cases"]]
    def qualified(entries):
        groups=collections.Counter(x["witness"]["quoteMint"] for x in entries)
        return len(entries)==2*PER_QUOTE and all(groups[q]==PER_QUOTE for q in (m.SOL,m.USDC)) and all(len(x["cases"])==len(SIZES) and {z["size"] for z in x["cases"]}==set(SIZES) and all(z.get("knownScopeExact") is True for z in x["cases"]) for x in entries)
    old_ok=qualified([x for x in results if x["witness"] in original_members])
    fixed_ok=qualified([x for x in results if x["witness"] in fixed_members])
    eligible_entries=[x for x in results if x["witness"]!=blocked_witness]
    ok=selected is not None and qualified(eligible_entries)
    report={"phase":"RUST.4-FULL-C.4R-C19","priorReportSha256":last_sha,"originalReportSha256":original_sha,"manifestSha256":a.digest(mp.read_bytes()),"selectedCurves":len(results),"caseCount":len(cases),"knownScopeExactCases":sum(z.get("knownScopeExact",False) for z in cases),"independentCurveSimulationPassed":old_ok,"combinedCurveSimulationPassed":fixed_ok,"separateSupportedCoveragePassed":ok,"separateSupportedCoverageCases":sum(len(x["cases"]) for x in eligible_entries),"unsupportedC14MemberPreserved":blocked_witness["mint"],"newSupplementSelected":selected is not None,"searchStatus":search_status,"scannedThrough":scan,"preflightCandidates":len(preflight),"originalSelectedCurves":len(original_members),"supplementalSelectedCurves":len(results)-len(original_members),
        "results":results,"rpcRequests":requests,"rpcStopped":stop,**dict.fromkeys(a.FLAGS,False),
        "limitations":["Ordinary direct retained v3 before migration only; mayhem, cashback, holder rewards, special tax and synthetic migration outside scope.",
        "Same-slot account-state and native CPI/log comparison; unsupported layouts and unavailable account state fail closed.",
        "Native fee getter, deployed ProgramData hashes, network fee and rent controls; no reproducible build attestation.",
        "Unsigned simulation only, no transactions submitted.","C14 unsupported member remains in original combined population; C19 supported coverage is separate, not a retroactive holdout pass.","Nominal supply basis follows ordinary Pump fee documentation; native rates and balances independently checked, but identical live/nominal fee tiers cannot distinguish the inputs. No burn history inferred."]}
    h.write_json(op,report)
    print(json.dumps({k:v for k,v in report.items() if k!="results"}|{"caseResults":[{"identity":x["witness"].get("pool",x["witness"].get("mint")),"status":x["status"],"cases":[{"size":z.get("size"),"status":z["status"],"exact":z.get("knownScopeExact",False),"reason":z.get("reason"),"preSlot":z.get("preSlot"),"positiveSlot":(z.get("rawSimulation") or {}).get("context",{}).get("slot"),"negativeSlot":(z.get("rawNegativeSimulation") or {}).get("context",{}).get("slot"),"negativeError":(z.get("rawNegativeSimulation") or {}).get("value",{}).get("err"),"checks":z.get("checks"),"attempt":z.get("attempt"),"reused":z.get("reusedFromPriorReport",False)} for z in x["cases"]]} for x in results],"report":str(op)},indent=2))
    return 0 if ok else 1
if __name__=="__main__":raise SystemExit(main())
