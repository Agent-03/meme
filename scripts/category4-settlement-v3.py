#!/usr/bin/env python3
"""C.2 settlement scope: exact pinned layout or explicitly excluded 8-zero LP suffix."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import struct
import time

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("evidence",HERE/"category4-accounting-evidence.py")
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
n=a.rpc.native
EXPECTED="9ef974b5d83488722a4b45582387ff228888586e52047cd7a7f96da9deb9508b"
LP=json.loads((HERE.parent/"rust/decoder/lp-research-schema.json").read_text())
FEE=json.loads((HERE.parent/"rust/decoder/fee-research-schema.json").read_text())["events"]
NAMES={"WithdrawEvent","DepositEvent","SweepPoolFeeEvent","ClaimCashbackEvent","CollectCoinCreatorFeeEvent"}
SCHEMAS={bytes(v["discriminator"]):(k,v["fields"]) for k,v in (LP|FEE).items() if k in NAMES}
INSTRUCTIONS={
 "withdraw":("WithdrawEvent",14,32),
 "deposit":("DepositEvent",14,32),
 "sweep_protocol_fee":("SweepPoolFeeEvent",12,8),
 "sweep_creator_fee":("SweepPoolFeeEvent",12,8),
 "claim_cashback":("ClaimCashbackEvent",9,8),
 "collect_coin_creator_fee":("CollectCoinCreatorFeeEvent",8,8)}
IX={a.hashlib.sha256(("global:"+k).encode()).digest()[:8]:k for k in INSTRUCTIONS}
def b58(b):
    v=int.from_bytes(b,"big");s=""
    while v:v,r=divmod(v,58);s=n.ALPHABET[r]+s
    return "1"*(len(b)-len(b.lstrip(b"\0")))+s
def prefix(payload):
    layout=SCHEMAS.get(payload[:8])
    if layout is None:return None
    name,fields=layout;pos=8;f={}
    for k,t in fields:
        size={"pubkey":32,"u64":8,"i64":8,"u8":1}[t]
        if pos+size>len(payload):return None
        b=payload[pos:pos+size];pos+=size
        f[k]=b58(b) if t=="pubkey" else int.from_bytes(b,"little",signed=t=="i64")
    tail=payload[pos:]
    if tail and not (name in LP and tail==bytes(8)):return None
    return name,f,tail
def parent_scope(seq,i):
    e=seq[i];height=e["height"]
    if type(height)!=int or height<2:return None
    p=None
    for j in range(i-1,-1,-1):
        x=seq[j]
        if x["outer"]!=e["outer"] or type(x["height"])!=int:return None
        if x["height"]<height:
            if x["height"]!=height-1:return None
            p=j;break
    if p is None:return None
    end=p+1
    while end<len(seq) and seq[end]["outer"]==e["outer"]:
        hh=seq[end]["height"]
        if type(hh)!=int:return None
        if hh<=seq[p]["height"]:break
        end+=1
    return (seq[p],seq[p+1:end]) if p<i<end else None
def token_balances(tx):
    keys=tx["transaction"]["message"]["accountKeys"]
    out=[]
    for label in ("preTokenBalances","postTokenBalances"):
        rows=tx["meta"].get(label)
        if not isinstance(rows,list):return None
        d={}
        for z in rows:
            i=z.get("accountIndex")
            if type(i)!=int or not 0<=i<len(keys):return None
            k=keys[i]["pubkey"];mint=z.get("mint");owner=z.get("owner");program=z.get("programId")
            v=z.get("uiTokenAmount",{}).get("amount")
            if not a.key(mint) or not isinstance(v,str) or not v.isascii() or not v.isdecimal() or len(v)>20 or not 0<=int(v)<2**64 or k in d:return None
            d[k]=(mint,owner,program,int(v))
        out.append(d)
    return out
def delta(bal,key,mint):
    if bal is None or any(key not in b for b in bal):return None
    p,c=(b[key] for b in bal)
    if p[:3]!=c[:3] or p[0]!=mint:return None
    return c[3]-p[3]
def transfer_exact(children,src,dst,amount):
    if src==dst or amount<=0:return False
    for account,sign in ((src,-1),(dst,1)):
        t=n.transfers(children,account)
        if t["unparsedTouchingInstructions"] or len(t["transfers"])!=1:return False
        z=t["transfers"][0]
        if z["source"]!=src or z["destination"]!=dst or z["type"] not in ("transfer","transferChecked") or z["feeEvidence"] is not None or int(z["amountRaw"])!=amount or int(t["creditRaw"])-int(t["debitRaw"])!=sign*amount:return False
    return True
def inspect(seq,i,identities,correct_lp_layout=False):
    ev=seq[i];payload=ev["payload"][len(n.CPI):];parsed=prefix(payload)
    out={"payload":payload.hex(),"eventPosition":[ev["outer"],ev["index"]],"status":"PREFIX_UNAVAILABLE"}
    if parsed is None:return out
    name,f,tail=parsed;out.update(event=name,fields=f,opaqueTailHex=tail.hex(),layoutFullyDecoded=not tail)
    link=parent_scope(seq,i)
    if link is None:return out|{"status":"PARENT_UNAVAILABLE"}
    p,children=link;raw=p["payload"];ix=IX.get(raw[:8]);acc=p["ix"].get("accounts")
    if p["ix"].get("programId")!=n.AMM or ix is None:return out|{"status":"UNSUPPORTED_PARENT"}
    expected,count,size=INSTRUCTIONS[ix]
    # Pinned deposit/withdraw account list includes program at index 14.
    # Preserve the historical A.2 evaluator for exact reproduction only.
    if correct_lp_layout and ix in ("withdraw","deposit"):count=15
    if name!=expected or len(raw)!=size or not isinstance(acc,list) or len(acc)!=count or not all(map(a.key,acc)) or acc[-1]!=n.AMM:return out|{"status":"PARENT_LAYOUT_MISMATCH"}
    if correct_lp_layout and ix in ("withdraw","deposit") and acc[11:13]!=["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]:
        return out|{"status":"LP_TOKEN_PROGRAM_MISMATCH"}
    out.update(instruction=ix,parentPosition=[p["outer"],p["index"]],accounts=acc)
    flows=[];bound=None;args_ok=True
    if name in LP:
        if [acc[j] for j in (0,2,6,7,8)]!=[f[k] for k in ("pool","user","user_base_token_account","user_quote_token_account","user_pool_token_account")]:return out|{"status":"EVENT_ACCOUNT_MISMATCH"}
        bound=identities.get(acc[0])=={(acc[0],acc[9],acc[10])}
        withdraw=ix=="withdraw";suffix="out" if withdraw else "in"
        lp=f["lp_token_amount_in" if withdraw else "lp_token_amount_out"]
        args=list(struct.unpack("<QQQ",raw[8:]))
        arg_names=("lp_token_amount_in","min_base_amount_out","min_quote_amount_out") if withdraw else ("lp_token_amount_out","max_base_amount_in","max_quote_amount_in")
        args_ok=args==[f[k] for k in arg_names]
        for vault,user,mint,k in [(acc[9],acc[6],acc[3],"base"),(acc[10],acc[7],acc[4],"quote")]:
            amount=f[k+"_amount_"+suffix]
            flows.append((vault,user,mint,amount) if withdraw else (user,vault,mint,amount))
        # LP supply mutation checked separately from transfers and balance deltas.
        lp_ops=[]
        for x in children:
            z=x["ix"];pa=z.get("parsed",{});info=pa.get("info",{}) if isinstance(pa,dict) else {}
            if z.get("programId") in n.TOKEN_PROGRAMS and info.get("mint")==acc[5] and info.get("account")==acc[8] and pa.get("type") in ("burn","burnChecked","mintTo","mintToChecked"):
                lp_ops.append((pa["type"],info.get("amount",info.get("tokenAmount",{}).get("amount"))))
        lp_exact=len(lp_ops)==1 and lp_ops[0][0] in (("burn","burnChecked") if withdraw else ("mintTo","mintToChecked")) and lp_ops[0][1]==str(lp)
        out.update(lpInstructionExact=lp_exact,lpAccount=acc[8],lpMint=acc[5],lpDelta=-lp if withdraw else lp)
    elif name=="SweepPoolFeeEvent":
        if [acc[j] for j in (0,2,3,6)]!=[f[k] for k in ("payer","pool","quote_mint","recipient")]:return out|{"status":"EVENT_ACCOUNT_MISMATCH"}
        bound=any(t[2]==acc[5] for t in identities.get(acc[2],set())) and len(identities.get(acc[2],set()))==1
        args_ok=f["bucket"]== (0 if ix=="sweep_protocol_fee" else 1)
        flows=[(acc[5],acc[7],acc[3],f["amount"])]
    elif name=="ClaimCashbackEvent":
        if acc[0]!=f["user"]:return out|{"status":"EVENT_ACCOUNT_MISMATCH"}
        flows=[(acc[4],acc[5],acc[2],f["amount"])]
    else:
        if [acc[j] for j in (2,4,5)]!=[f[k] for k in ("coin_creator","coin_creator_vault_ata","coin_creator_token_account")]:return out|{"status":"EVENT_ACCOUNT_MISMATCH"}
        flows=[(acc[4],acc[5],acc[0],f["coin_creator_fee"])]
    exact=all(transfer_exact(children,src,dst,amount) for src,dst,mint,amount in flows)
    out.update(argumentsAndRoleExact=args_ok,poolVaultAddressBound=bound,scopedTransfersExact=exact,flows=flows)
    out["status"]="SCOPED_SETTLEMENT_CANDIDATE" if exact and args_ok and out.get("lpInstructionExact",True) else "SETTLEMENT_UNRECONCILED"
    return out
def evaluate(tx,expected,identities,correct_lp_layout=False):
    seq=n.flatten(tx)
    if seq is None:return {"status":"INNER_INSTRUCTIONS_UNAVAILABLE"}
    indexes=[i for i,e in enumerate(seq) if e["ix"].get("programId")==n.AMM and e["payload"].startswith(n.CPI) and e["payload"][8:16] in SCHEMAS]
    actual=collections.Counter(seq[i]["payload"][8:].hex() for i in indexes)
    # All archive-observed payloads must have matching multiplicity; new CPI-only
    # events are retained but not treated as original observed events.
    matches=all(actual[p]>=count for p,count in expected.items())
    rows=[inspect(seq,i,identities,correct_lp_layout) for i in indexes]
    all_scoped=bool(rows) and all(row["status"]=="SCOPED_SETTLEMENT_CANDIDATE" for row in rows)
    flows=collections.defaultdict(int)
    for row in rows:
        for src,dst,mint,amount in row.get("flows",[]):
            flows[src,mint]-=amount;flows[dst,mint]+=amount
        if "lpDelta" in row:flows[row["lpAccount"],row["lpMint"]]+=row["lpDelta"]
    balances=token_balances(tx)
    endpoints=[{"account":k,"mint":mint,"predictedDelta":v,"actualDelta":delta(balances,k,mint)} for (k,mint),v in sorted(flows.items())]
    exact=bool(endpoints) and all(z["actualDelta"]==z["predictedDelta"] for z in endpoints)
    return {"status":"NATIVE_SETTLEMENT_CANDIDATE" if matches and all_scoped and exact else "UNRECONCILED",
            "archivePayloadMultiplicityCovered":matches,"archivePayloadMultiplicityExact":actual==expected,
            "allScoped":all_scoped,"tokenEndpointsExact":exact,"events":rows,"tokenEndpoints":endpoints,
            "nativeFeeLamports":tx["meta"].get("fee"),
            "allTransactionCostsVerified":False}

def pool_source_proof(tx,seq,rows,identities):
    """Separate pool quote-vault conservation from recipient account lifecycle.
    Full transaction status is unchanged. Every source transfer is enumerated
    and matched; no fee inferred from an endpoint residual.
    """
    balances=token_balances(tx)
    grouped=collections.defaultdict(list)
    for row in rows:
        if row.get("event")!="SweepPoolFeeEvent":continue
        row["poolSourceExact"]=False
        if row.get("status")!="SCOPED_SETTLEMENT_CANDIDATE" or row.get("poolVaultAddressBound") is not True:continue
        if row.get("argumentsAndRoleExact") is not True or row.get("scopedTransfersExact") is not True:continue
        if len(row.get("flows",[]))!=1:continue
        src,dst,mint,amount=row["flows"][0]
        if amount<=0:continue
        grouped[src].append((row,src,dst,mint,amount))
    for src,group in grouped.items():
        if balances is None or any(src not in b for b in balances):continue
        p,c=(b[src] for b in balances)
        first=group[0][0];pool=first["fields"]["pool"];mint=group[0][3]
        if p[:3]!=c[:3] or p[:3]!=(mint,pool,first["accounts"][4]) or p[2] not in n.TOKEN_PROGRAMS:continue
        if any(row["fields"]["pool"]!=pool or q!=mint or row["accounts"][4]!=p[2] for row,_,_,q,_ in group):continue
        # Whole-transaction source transfers must be exactly the scoped sweeps.
        # Reject other transfers, token-fee evidence, unparsed source transfers,
        # and source-account mutation instructions outside simple transfers.
        t=n.transfers(seq,src)
        want=collections.Counter((s,d,str(v)) for _,s,d,_,v in group)
        actual=collections.Counter((x["source"],x["destination"],x["amountRaw"]) for x in t["transfers"])
        if t["unparsedTouchingInstructions"] or actual!=want or any(x["type"] not in ("transfer","transferChecked") or x["feeEvidence"] is not None for x in t["transfers"]):continue
        unsafe=False
        for x in seq:
            ix=x["ix"]
            if ix.get("programId") not in n.TOKEN_PROGRAMS:continue
            pa=ix.get("parsed")
            if isinstance(pa,dict):
                info=pa.get("info",{})
                if not isinstance(info,dict):unsafe=True;break
                if src in info.values() and pa.get("type") not in ("transfer","transferChecked"):unsafe=True;break
            elif src in (ix.get("accounts") or []):unsafe=True;break
        if unsafe or c[3]-p[3]!=-sum(v for _,_,_,_,v in group):continue
        for row,_,_,_,_ in group:
            row["poolSourceExact"]=True
            row["poolSourceEvidence"]={"account":src,"mint":mint,"owner":pool,"tokenProgram":p[2],"preRaw":p[3],"postRaw":c[3],"totalScopedSweepRaw":sum(v for _,_,_,_,v in group),"matchedTransferCount":len(group),
                "recipientLedgerVerified":False}
_old_evaluate=evaluate
def evaluate(tx,expected,identities,correct_lp_layout=False):
    result=_old_evaluate(tx,expected,identities,correct_lp_layout)
    if tx.get("meta",{}).get("err",1) is not None:return result
    seq=n.flatten(tx)
    if seq is not None:pool_source_proof(tx,seq,result.get("events",[]),identities)
    return result
