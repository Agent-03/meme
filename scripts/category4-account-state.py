#!/usr/bin/env python3
"""Category 4 A.4/B.1: frozen mismatch evidence + same-context native account inventory.
Read-only getMultipleAccounts, maximum two requests. No quotes or transactions submitted.
"""
import argparse
import base64
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import time
import urllib.request
import urllib.parse
import urllib.error

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("evidence",HERE/"category4-accounting-evidence.py")
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
n=a.rpc.native
SCHEMA=json.loads((HERE.parent/"rust/decoder/category4-account-schema.json").read_text())
AMM=n.AMM
FEE="pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"
PUMP="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
LEGACY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN22="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
SOL="So11111111111111111111111111111111111111112"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
P=2**255-19
D=-121665*pow(121666,-1,P)%P
def b58(b):
    v=int.from_bytes(b,"big");s=""
    while v:v,r=divmod(v,58);s=n.ALPHABET[r]+s
    return "1"*(len(b)-len(b.lstrip(b"\0")))+s
def on_curve(b):
    # Compressed Edwards-Y decompression existence, not prime subgroup membership.
    y=int.from_bytes(b,"little")&((1<<255)-1)
    y%=P
    y2=y*y%P;den=(D*y2+1)%P
    if den==0:return False
    x2=(y2-1)*pow(den,-1,P)%P
    return x2==0 or pow(x2,(P-1)//2,P)==1
def pda(program,*seeds):
    k=n.decode(program)
    if len(k)!=32 or any(len(s)>32 for s in seeds):raise ValueError("invalid PDA seeds")
    for bump in range(255,-1,-1):
        b=hashlib.sha256(b"".join(seeds)+bytes([bump])+k+b"ProgramDerivedAddress").digest()
        if not on_curve(b):return b58(b)
    raise ValueError("no PDA")
def canonical_pool(mint,quote):
    mk=n.decode(mint);qk=n.decode(quote)
    authority=n.decode(pda(PUMP,b"pool-authority",mk))
    return pda(AMM,b"pool",bytes(2),authority,mk,qk)
class Reader:
    def __init__(self,b):self.b=b;self.i=0
    def take(self,k):
        if self.i+k>len(self.b):raise ValueError("short account")
        v=self.b[self.i:self.i+k];self.i+=k;return v
    def read(self,t):
        if t=="pubkey":return b58(self.take(32))
        if t=="bool":
            v=self.take(1)[0]
            if v>1:raise ValueError("invalid bool")
            return bool(v)
        if isinstance(t,str):
            if t not in ("u8","u16","u32","u64","u128","i64","i128"):raise ValueError("unknown primitive")
            return int.from_bytes(self.take(int(t[1:])//8),"little",signed=t[0]=="i")
        if "defined" in t:return self.fields(t["defined"]["name"])
        if "array" in t:
            kind,num=t["array"];return [self.read(kind) for _ in range(num)]
        if "vec" in t:
            num=self.read("u32")
            if num>1024:raise ValueError("vector limit")
            return [self.read(t["vec"]) for _ in range(num)]
        raise ValueError("unknown type")
    def fields(self,name):return {k:self.read(t) for k,t in SCHEMA["types"][name]}
def raw_account(account,owner=None):
    if not isinstance(account,dict) or (owner is not None and account.get("owner")!=owner):raise ValueError("missing account or wrong owner")
    data=account.get("data")
    if not isinstance(data,list) or len(data)!=2 or data[1]!="base64" or len(data[0])>300000:raise ValueError("invalid account encoding")
    return base64.b64decode(data[0],validate=True)
def config(account,name,owner):
    b=raw_account(account,owner);r=Reader(b)
    if r.take(8)!=bytes(SCHEMA["accounts"][name]):raise ValueError("wrong discriminator")
    f=r.fields(name);tail=b[r.i:]
    if any(tail):raise ValueError("unrecognized nonzero suffix")
    return {"fields":f,"decodedBytes":r.i,"accountBytes":len(b),"zeroPaddingBytes":len(tail),"layout":"PINNED_PREFIX_ZERO_PADDING" if tail else "EXACT_PINNED_LENGTH"}
def extensions(b,base,kind,owner):
    if owner==LEGACY:
        if len(b)!=base:raise ValueError("legacy length mismatch")
        return []
    if owner!=TOKEN22:raise ValueError("unknown token program")
    if len(b)==base:return []
    if len(b)<166 or any(b[base:165]) or b[165]!=kind:raise ValueError("invalid extension account header")
    r=Reader(b);r.i=166;out=[];seen=set()
    while r.i<len(b):
        if not any(b[r.i:]):break
        typ=r.read("u16");size=r.read("u16")
        if typ==0 or typ in seen:raise ValueError("duplicate/invalid extension")
        seen.add(typ);value=r.take(size)
        out.append({"type":typ,"bytes":size,"sha256":a.digest(value)})
    return out
def option_tag(b,i):
    v=int.from_bytes(b[i:i+4],"little")
    if v not in (0,1):raise ValueError("invalid option tag")
    return bool(v)
def mint(account):
    owner=account.get("owner") if isinstance(account,dict) else None
    b=raw_account(account)
    if len(b)<82 or b[45]!=1:raise ValueError("uninitialized mint")
    return {"ownerProgram":owner,"supplyRaw":str(int.from_bytes(b[36:44],"little")),"decimals":b[44],
            "mintAuthorityPresent":option_tag(b,0),"freezeAuthorityPresent":option_tag(b,46),
            "extensions":extensions(b,82,1,owner)}
def vault(account,mint_key,pool):
    owner=account.get("owner") if isinstance(account,dict) else None
    b=raw_account(account)
    if len(b)<165 or b58(b[:32])!=mint_key or b58(b[32:64])!=pool or b[108]!=1:raise ValueError("vault identity/state mismatch")
    return {"ownerProgram":owner,"amountRaw":str(int.from_bytes(b[64:72],"little")),
            "delegatePresent":option_tag(b,72),"nativeReservePresent":option_tag(b,109),
            "nativeReserveRaw":str(int.from_bytes(b[113:121],"little")) if option_tag(b,109) else None,
            "closeAuthorityPresent":option_tag(b,129),"extensions":extensions(b,165,2,owner)}
def request_keys(w):
    if canonical_pool(w["mint"],w["quoteMint"])!=w["pool"]:raise ValueError("canonical PDA mismatch")
    return [w["pool"],w["baseVault"],w["quoteVault"],w["mint"],w["quoteMint"],
            pda(AMM,b"global_config"),pda(FEE,b"fee_config",n.decode(AMM)),AMM,FEE]
def inspect(w,keys,result):
    slot=result.get("context",{}).get("slot");accounts=result.get("value")
    if type(slot)!=int or slot<w["slot"] or not isinstance(accounts,list) or len(accounts)!=len(keys):raise ValueError("RPC context or set mismatch")
    labels=("pool","baseVault","quoteVault","baseMint","quoteMint","globalConfig","feeConfig","ammProgram","feeProgram")
    funcs=(lambda z:config(z,"Pool",AMM),lambda z:vault(z,w["mint"],w["pool"]),
           lambda z:vault(z,w["quoteMint"],w["pool"]),mint,mint,lambda z:config(z,"GlobalConfig",AMM),
           lambda z:config(z,"FeeConfig",FEE),
           lambda z:program(z),lambda z:program(z))
    out={}
    for label,f,account in zip(labels,funcs,accounts):
        try:out[label]={"status":"PARSED_CANDIDATE",**f(account)}
        except (ValueError,TypeError,KeyError,AttributeError,IndexError) as e:out[label]={"status":"UNAVAILABLE","reason":str(e)[:160]}
    pf=out["pool"].get("fields",{})
    bound=all(pf.get(k)==v for k,v in (("base_mint",w["mint"]),("quote_mint",w["quoteMint"]),
              ("pool_base_token_account",w["baseVault"]),("pool_quote_token_account",w["quoteVault"])))
    counter=None
    if bound and out["quoteVault"]["status"]=="PARSED_CANDIDATE":
        q=int(out["quoteVault"]["amountRaw"]);p=pf["protocol_fees"];c=pf["creator_fees"];y=q+pf["virtual_quote_reserves"]
        if p+c<=q and 0<y<2**64:counter={"rawQuote":str(q),"effectiveQuoteHypothesis":str(y),"rawLessCountersHypothesis":str(q-p-c)}
    return {"slot":slot,"keys":dict(zip(labels,keys)),"accounts":out,"poolIdentityBound":bound,
            "mintVaultProgramAgreement":all(out[v].get("ownerProgram") is not None and out[v].get("ownerProgram")==out[m].get("ownerProgram") for v,m in (("baseVault","baseMint"),("quoteVault","quoteMint"))),
            "counterCandidate":counter,"allAccountsParsed":all(v["status"]=="PARSED_CANDIDATE" for v in out.values())}
def program(z):
    if not isinstance(z,dict) or z.get("executable") is not True:raise ValueError("not executable program account")
    b=raw_account(z)
    return {"owner":z["owner"],"accountBytes":len(b),"accountSha256":a.digest(b),
            "programDataAddress":b58(b[4:36]) if z["owner"]=="BPFLoaderUpgradeab1e11111111111111111111111" and len(b)==36 and b[:4]==bytes([2,0,0,0]) else None}
def rpc(key,keys,min_slot,index):
    body=json.dumps({"jsonrpc":"2.0","id":index,"method":"getMultipleAccounts","params":[keys,{"encoding":"base64","commitment":"confirmed","minContextSlot":min_slot}]}).encode()
    url="https://mainnet.helius-rpc.com/?"+urllib.parse.urlencode({"api-key":key})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    req=urllib.request.Request(url,data=body,headers={"Content-Type":"application/json"})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as res:raw=res.read(4*1024*1024+1)
        if len(raw)>4*1024*1024:return "RESPONSE_TOO_LARGE",None
        v=json.loads(raw)
        if v.get("id")!=index:return "RPC_ID_MISMATCH",None
        if "error" in v:return "RPC_ERROR_"+str(v["error"].get("code")),None
        return ("SUCCESS",v["result"]) if isinstance(v.get("result"),dict) else ("INVALID_RESULT",None)
    except urllib.error.HTTPError as e:return "HTTP_"+str(e.code),None
    except (ValueError,OSError,TypeError):return "TRANSPORT_OR_RESPONSE_ERROR",None
def summarize(out,path):
    if out["phase"]!="RUST.4-FULL-A.4-B.1":raise ValueError("wrong report phase")
    failure=out["failure"]
    previous=failure["previous"];current=failure["current"]
    summary=[]
    fields={"flat_fees","fee_tiers","stable_fee_tiers","exotic_flat_fees","lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points","disable_flags","buyback_basis_points","creator_fee_bps","protocol_fees","creator_fees","virtual_quote_reserves","is_cashback_coin","is_mayhem_mode","is_holder_reward"}
    for original in out["accountCaptures"]:
        if "rawResponse" in original and a.digest(a.h.stable(original["rawResponse"]))!=original["responseSha256"]:raise ValueError("saved response digest mismatch")
        x={k:v for k,v in original.items() if k!="rawResponse"}
        if "inspection" in x:
            y=dict(x["inspection"])
            y["accounts"]={k:({kk:vv for kk,vv in z.items() if kk!="fields"}|({"fields":{kk:vv for kk,vv in z["fields"].items() if kk in fields}} if "fields" in z else {})) for k,z in y["accounts"].items()}
            x["inspection"]=y
        summary.append(x)
    return {"phase":out["phase"],"failure":{"pool":previous["pool"],"previous":previous,"current":current,"comparison":failure["comparison"],"steps":failure["steps"]},
            "failureMarketRows":len(out["failureMarketEvidence"]),"accountCaptures":summary,"rpcRequests":out["rpcRequests"],"rpcStopped":out["rpcStopped"],"report":str(path)}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--prior",type=Path)
    p.add_argument("--archive",type=Path);p.add_argument("--replay",type=Path);p.add_argument("--output",type=Path)
    p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true")
    p.add_argument("--summarize",type=Path,help="Print an existing capture without RPC or database reads")
    args=p.parse_args()
    if args.summarize is not None:
        if args.execute or any(v is not None for v in (args.prior,args.archive,args.replay,args.output)):p.error("--summarize is a standalone offline mode")
        if args.summarize.is_symlink() or not args.summarize.is_file():p.error("invalid report path")
        print(json.dumps(summarize(json.loads(args.summarize.read_text()),args.summarize),indent=2))
        return
    if any(v is None for v in (args.prior,args.archive,args.replay,args.output)):p.error("capture requires --prior, --archive, --replay and --output")
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    manifest,anchors,identities,_,_,_,_=a.inventory(args)
    v=json.loads(args.replay.read_text())
    if v["phase"]!="RUST.4-FULL-A.3R" or v["archiveSha256"]!=a.ARCHIVE or v["plan"]["checkpointHash"]!=a.HASH or v["counts"]["eligible:ACTIVE"]!=137 or v["counts"]["exact:ACTIVE"]!=136:raise ValueError("wrong replay")
    rows=v["intervals"];failed=[x for x in rows if not x["exact"]]
    if len(rows)!=164 or len(failed)!=1:raise ValueError("wrong replay membership")
    # Exact original failed interval retained with no automatic removal.
    failure=failed[0]
    for row in rows:
        for label in ("previous","current"):
            x=row[label];s=anchors[x["receipt"]]
            if any(x.get(k)!=val for k,val in s.items()):raise ValueError("anchor changed")
    plan=json.loads(args.prior.read_text())["plan"]
    with a.h.readonly(args.directory) as db:
        raw,fee,lp,_=a.read_archive(args.archive,db,plan)
        witness={z["receiptId"]:z["witness"] for z in raw}
        f=failure["previous"];c=failure["current"]
        market=[]
        for row in db.execute("SELECT key,slot,receipt_id,signature,name,body FROM event WHERE program='pumpswap' AND slot BETWEEN ? AND ? AND receipt_id<=? ORDER BY slot,receipt_id,ordinal LIMIT 50001",(f["slot"],c["slot"],a.THROUGH)):
            body=json.loads(row[5]);fields=body.get("fields",{})
            if fields.get("pool")==f["pool"]:market.append({"key":row[0],"slot":row[1],"receipt":row[2],"signature":row[3],"name":row[4],"fields":fields})
        if len(market)>5000:raise ValueError("failure evidence limit")
    # Deterministic controls: most recent exact active interval per quote asset.
    choices=[]
    for q in (SOL,USDC):
        eligible=[x for x in rows if x["exact"] and x["steps"] and x["current"]["quote"]==q]
        if eligible:choices.append(witness[max(eligible,key=lambda x:x["current"]["receipt"])["current"]["receipt"]])
    results=[];requests=0;stopped=None;secret=None
    for i,w in enumerate(choices,1):
        keys=request_keys(w);entry={"historicalAnchor":{"pool":w["pool"],"mint":w["mint"],"quoteMint":w["quoteMint"],"slot":w["slot"]},"requestedAccounts":keys,"status":"PLAN_ONLY"}
        if args.execute and not stopped:
            if secret is None:secret=a.rpc.rpc.env_key(args.env)
            requests+=1;status,result=rpc(secret,keys,w["slot"],i);entry["status"]=status
            if result is not None:
                entry["rawResponse"]=result;entry["responseSha256"]=a.digest(a.h.stable(result))
                try:entry["inspection"]=inspect(w,keys,result)
                except ValueError as e:entry["inspectionError"]=str(e)
            if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stopped=status
        results.append(entry)
    out={"phase":"RUST.4-FULL-A.4-B.1","replaySha256":a.digest(args.replay.read_bytes()),"failure":failure,
         "failureMarketEvidence":market,"accountCaptures":results,"rpcRequests":requests,"rpcStopped":stopped,
         **dict.fromkeys(a.FLAGS,False),"limitations":["One original mismatch retained; no changes to historical eligibility or economics.",
            "Current account captures are not historical state and cannot qualify historical quotes.",
            "Pinned layouts and opaque token extension types do not establish current fee selection, token semantics, deployed binary or executable quotes."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as handle:json.dump(out,handle,indent=2)
    print(json.dumps(summarize(out,args.output),indent=2))
if __name__=="__main__":main()
