#!/usr/bin/env python3
"""Category 4 B.2: native read-only fee getter simulation and one missing USDC capture.
No wallet keys, signing, swap construction, or transaction submission.
"""
import argparse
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
import time
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("account_state",HERE/"category4-account-state.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a=m.a
FEE_IDL="a06cfeca8aed4d984091c023ec4d5ef3fa0bdda7"
GET_FEES=bytes([154,237,138,92,162,2,162,187])
RATE_KEYS=("lp_fee_bps","protocol_fee_bps","creator_fee_bps")
MAX_U64=2**64-1
MAX_U128=2**128-1
def tier(tiers,cap):
    if type(cap)!=int or not 0<=cap<=MAX_U128 or not isinstance(tiers,list) or not tiers:raise ValueError("invalid tier inputs")
    thresholds=[t["market_cap_lamports_threshold"] for t in tiers]
    if any(type(v)!=int or not 0<=v<=MAX_U128 for v in thresholds) or thresholds!=sorted(set(thresholds)):raise ValueError("unordered or duplicate thresholds")
    for t in tiers:
        f=t["fees"];rates=[f[k] for k in RATE_KEYS]
        if any(type(v)!=int or not 0<=v<10000 for v in rates) or sum(rates)>=10000:raise ValueError("invalid tier fee rates")
    return next((t for t in reversed(tiers) if cap>=t["market_cap_lamports_threshold"]),tiers[0])
def token_screen(vault,mint):
    # Pinned SPL Token-2022 extension IDs: ImmutableOwner 7,
    # MetadataPointer 18, TokenMetadata 19. Do not permit unknown or
    # transfer-affecting extensions. This is a candidate screen, not execution proof.
    vo=vault["ownerProgram"];mo=mint["ownerProgram"]
    return (vo==mo and vo in (m.LEGACY,m.TOKEN22) and not vault["delegatePresent"] and not vault["closeAuthorityPresent"]
            and not mint["freezeAuthorityPresent"] and not mint["mintAuthorityPresent"]
            and all(x["type"]==7 and x["bytes"]==0 for x in vault["extensions"])
            and all((x["type"]==18 and x["bytes"]==64) or (x["type"]==19 and x["bytes"]>=64) for x in mint["extensions"]))
def plan(c):
    ins=c["inspection"]
    if not ins["allAccountsParsed"] or not ins["poolIdentityBound"] or not ins["mintVaultProgramAgreement"] or ins["counterCandidate"] is None:raise ValueError("incomplete account witness")
    p=ins["accounts"];f=p["pool"]["fields"];q=c["historicalAnchor"]["quoteMint"]
    if q not in (m.SOL,m.USDC):raise ValueError("unsupported quote")
    if f["is_mayhem_mode"] or f["is_cashback_coin"] or f["is_holder_reward"] or f["can_edit_creator_fee"] or f["creator_fee_bps"]!=0:raise ValueError("special fee mode outside initial candidate")
    if p["globalConfig"]["fields"]["disable_flags"]&24:raise ValueError("swap disabled")
    b=int(p["baseVault"]["amountRaw"]);raw=int(p["quoteVault"]["amountRaw"]);effective=int(ins["counterCandidate"]["effectiveQuoteHypothesis"]);supply=int(p["baseMint"]["supplyRaw"])
    if min(b,raw,effective,supply)<=0:raise ValueError("invalid reserve/supply")
    tiers=p["feeConfig"]["fields"]["fee_tiers" if q==m.SOL else "stable_fee_tiers"]
    caps={"rawQuote":raw*supply//b,"effectiveQuote":effective*supply//b}
    choices={k:{"marketCapRaw":str(v),**tier(tiers,v)} for k,v in caps.items()}
    checks={"baseTokenExtensionCandidate":token_screen(p["baseVault"],p["baseMint"]),"quoteTokenExtensionCandidate":token_screen(p["quoteVault"],p["quoteMint"]),
            "quoteDecimals":p["quoteMint"]["decimals"]==(9 if q==m.SOL else 6),
            "quoteNativeFlag":p["quoteVault"]["nativeReservePresent"]==(q==m.SOL),
            "baseNotNative":not p["baseVault"]["nativeReservePresent"]}
    return {"quoteMint":q,"pool":c["historicalAnchor"]["pool"],"captureSlot":ins["slot"],"marketCapCandidates":choices,
            "rawAndEffectiveTierAgree":choices["rawQuote"]["fees"]==choices["effectiveQuote"]["fees"],
            "tokenChecks":checks,"tokenScreenPassed":all(checks.values()),"feeConfigKey":ins["keys"]["feeConfig"],
            "feeConfigAccount":c["rawResponse"]["value"][6],"creatorIdentity":f["coin_creator"],
            "buybackBps":p["globalConfig"]["fields"]["buyback_basis_points"],
            "feeGetterVerified":False,"ammFeeApplicationVerified":False}
def shortvec(n):
    if type(n)!=int or not 0<=n<=65535:raise ValueError("shortvec bounds")
    b=[]
    while n>=128:b.append((n&127)|128);n>>=7
    return bytes(b+[n])
def wire(payer,config,cap,quote):
    """Legacy message with one unsigned fee payer and one readonly getter.
    A zero signature/blockhash is intentionally unusable for submission.
    """
    keys=[payer,config,m.AMM,m.FEE]
    if len(set(keys))!=4 or any(len(m.n.decode(k))!=32 for k in keys) or len(m.n.decode(quote))!=32 or not 0<=cap<=MAX_U128:raise ValueError("invalid simulation inputs")
    data=GET_FEES+b"\x01"+cap.to_bytes(16,"little")+m.n.decode(quote)
    message=bytes([1,0,3])+shortvec(4)+b"".join(m.n.decode(k) for k in keys)+bytes(32)
    message+=shortvec(1)+bytes([3])+shortvec(2)+bytes([1,2])+shortvec(len(data))+data
    return base64.b64encode(shortvec(1)+bytes(64)+message).decode()
def simulate(key,payer,pl,cap,index):
    config=pl["feeConfigKey"]
    body=json.dumps({"jsonrpc":"2.0","id":index,"method":"simulateTransaction","params":[wire(payer,config,cap,pl["quoteMint"]),
           {"encoding":"base64","commitment":"confirmed","sigVerify":False,"replaceRecentBlockhash":True,"minContextSlot":pl["captureSlot"],
            "accounts":{"encoding":"base64","addresses":[config]}}]}).encode()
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
def verify(pl,cap,expected,result):
    slot=result.get("context",{}).get("slot");v=result.get("value",{})
    if type(slot)!=int or slot<pl["captureSlot"] or not isinstance(v,dict) or "err" not in v or v["err"] is not None:
        return {"status":"SIMULATION_NOT_SUCCESSFUL","slot":slot,"error":v.get("err") if isinstance(v,dict) else None}
    ret=v.get("returnData");accounts=v.get("accounts")
    if not isinstance(ret,dict) or ret.get("programId")!=m.FEE or not isinstance(ret.get("data"),list) or len(ret["data"])!=2 or ret["data"][1]!="base64":
        return {"status":"FEE_RETURN_DATA_UNAVAILABLE","slot":slot}
    try:
        raw=base64.b64decode(ret["data"][0],validate=True)
        if len(raw)!=24:raise ValueError("wrong fee return length")
        fees=dict(zip(RATE_KEYS,struct.unpack("<QQQ",raw)))
        matching=isinstance(accounts,list) and len(accounts)==1 and m.raw_account(accounts[0],m.FEE)==m.raw_account(pl["feeConfigAccount"],m.FEE)
    except (ValueError,TypeError,KeyError,IndexError):
        return {"status":"FEE_RETURN_OR_CONFIG_UNAVAILABLE","slot":slot}
    return {"status":"NATIVE_FEE_GETTER_EXACT" if matching and fees==expected else "FEE_GETTER_UNRECONCILED",
            "slot":slot,"marketCapRaw":str(cap),"expectedFees":expected,"returnedFees":fees,
            "sameFeeConfigBytes":matching,"sameCaptureSlot":slot==pl["captureSlot"],"unitsConsumed":v.get("unitsConsumed")}
def choose_payer(root):
    # Public fee payer from a previously successful, identity-checked cached
    # transaction. Used only as a simulation message account; no signature
    # or transfer is requested and no funds can be debited on chain.
    manifest=json.loads((root/"manifest.json").read_text())
    if a.digest(a.h.stable(manifest))!="9ef974b5d83488722a4b45582387ff228888586e52047cd7a7f96da9deb9508b":raise ValueError("wrong manifest")
    eligible=[]
    for t in manifest["targets"]:
        cached=a.rpc.cache_read(root/"transactions"/(t["signature"]+".json"),t["signature"],t["slot"])
        if cached is None:continue
        tx=cached["transaction"];keys=tx["transaction"]["message"].get("accountKeys",[]);pre=tx["meta"].get("preBalances",[])
        if keys and pre and isinstance(keys[0],dict) and keys[0].get("signer") is True and keys[0].get("writable") is True and a.key(keys[0].get("pubkey")) and type(pre[0])==int and pre[0]>=10000000:
            eligible.append((pre[0],keys[0]["pubkey"],t["signature"]))
    if not eligible:raise ValueError("no observed simulation payer candidate")
    _,payer,sig=max(eligible)
    return payer,sig
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--capture",type=Path,required=True);p.add_argument("--replay",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True);p.add_argument("--archive",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    saved=json.loads(args.capture.read_text());m.summarize(saved,args.capture)
    if saved["replaySha256"]!=a.digest(args.replay.read_bytes()):raise ValueError("capture/replay mismatch")
    replay=json.loads(args.replay.read_text())
    if replay["phase"]!="RUST.4-FULL-A.3R" or replay["archiveSha256"]!=a.ARCHIVE or replay["counts"]["exact:ACTIVE"]!=136:raise ValueError("wrong replay")
    _,anchors,_,_,_,_,_=a.inventory(args)
    captures=list(saved["accountCaptures"])
    prior=json.loads(args.prior.read_text())
    with a.h.readonly(args.directory) as db:
        raw,_,_,_=a.read_archive(args.archive,db,prior["plan"])
        witnesses={z["receiptId"]:z["witness"] for z in raw}
    requests=0;secret=None;stop=None
    # Recover missing USDC sample without repeating successful SOL acquisition.
    if not any(c["historicalAnchor"]["quoteMint"]==m.USDC for c in captures):
        rows=[x for x in replay["intervals"] if x["exact"] and x["steps"] and x["current"]["quote"]==m.USDC]
        if rows:
            r=max(rows,key=lambda x:x["current"]["receipt"])["current"]
            if any(r.get(k)!=v for k,v in anchors[r["receipt"]].items()):raise ValueError("USDC anchor mismatch")
            w=witnesses[r["receipt"]];keys=m.request_keys(w)
            c={"historicalAnchor":{"pool":w["pool"],"mint":w["mint"],"quoteMint":w["quoteMint"],"slot":w["slot"]},"requestedAccounts":keys,"status":"PLAN_ONLY"}
            if args.execute:
                secret=a.rpc.rpc.env_key(args.env);requests+=1
                status,res=m.rpc(secret,keys,w["slot"],requests);c["status"]=status
                if res is not None:
                    c["rawResponse"]=res;c["responseSha256"]=a.digest(a.h.stable(res))
                    try:c["inspection"]=m.inspect(w,keys,res)
                    except ValueError as e:c["inspectionError"]=str(e)
                if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stop=status
            captures.append(c)
    payer,sig=choose_payer(args.capture.parent)
    results=[]
    for c in captures:
        entry={"historicalAnchor":c["historicalAnchor"],"captureStatus":c["status"]}
        try:
            # Reparse the original bytes, not the cached interpretation.
            raw=c["rawResponse"]
            if a.digest(a.h.stable(raw))!=c["responseSha256"]:raise ValueError("account response hash mismatch")
            w=c["historicalAnchor"]|{"baseVault":c["requestedAccounts"][1],"quoteVault":c["requestedAccounts"][2]}
            if c["requestedAccounts"]!=m.request_keys(w):raise ValueError("requested account identities mismatch")
            c["inspection"]=m.inspect(w,c["requestedAccounts"],raw)
            pl=plan(c)
        except (ValueError,KeyError,TypeError) as e:
            results.append(entry|{"status":"CANDIDATE_UNAVAILABLE","reason":str(e)});continue
        entry["candidate"]={k:v for k,v in pl.items() if k!="feeConfigAccount"}
        # Check actual cap and a fixed discriminating low-tier cap. Do not
        # choose based on returned fees; no more than four simulations.
        cap=int(pl["marketCapCandidates"]["effectiveQuote"]["marketCapRaw"])
        ts=c["inspection"]["accounts"]["feeConfig"]["fields"]["fee_tiers" if pl["quoteMint"]==m.SOL else "stable_fee_tiers"]
        caps=list(dict.fromkeys([cap,0]));checks=[]
        for v in caps:
            expected=tier(ts,v)["fees"];check={"marketCapRaw":str(v),"expectedFees":expected,"status":"PLAN_ONLY"}
            if args.execute and not stop:
                if secret is None:secret=a.rpc.rpc.env_key(args.env)
                requests+=1;status,res=simulate(secret,payer,pl,v,requests)
                check["status"]=status
                if res is not None:check["rawSimulation"]=res;check["simulationSha256"]=a.digest(a.h.stable(res));check["verification"]=verify(pl,v,expected,res)
                if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stop=status
            checks.append(check)
        entry["checks"]=checks;entry["status"]="FEE_GETTER_CANDIDATES";results.append(entry)
    out={"phase":"RUST.4-FULL-B.2","sourceCaptureSha256":a.digest(args.capture.read_bytes()),"feeIdlBlob":FEE_IDL,
         "simulationPayer":payer,"payerEvidenceSignature":sig,"rpcRequests":requests,"rpcStopped":stop,
         "accountCaptures":captures,"results":results,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Fee getter checks only; no swap, no signer keys or submission. Public payer is a simulation-only account.",
                        "Exact fee lookup is not proof of which valuation or routing the AMM applies. Changed config bytes block equality.",
                        "Token extension allowlist is a preliminary semantic screen, not token transfer simulation. Historical mismatch, both sweep roles and independent holdout remain open."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as handle:json.dump(out,handle,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k not in ("accountCaptures","results")}|
         {"results":[x|{"checks":[{k:v for k,v in z.items() if k!="rawSimulation"} for z in x.get("checks",[])]} for x in results],"report":str(args.output)},indent=2))
if __name__=="__main__":main()
