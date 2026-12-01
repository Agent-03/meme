#!/usr/bin/env python3
"""Bounded native Mayhem RPC evidence capture. Explicit user-run read-only probe."""
import argparse
import collections
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import urllib.request
import urllib.parse
import urllib.error
spec=importlib.util.spec_from_file_location("native",Path(__file__).with_name("rust7m-native.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
PUMP="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
CPI=bytes.fromhex("e445a52e51cb9a1d")
ALPHABET=m.ALPHABET
IX={"020e3d8aaa8e0e5f":"add_quote_control_mint","6f79153828185ed1":"add_quote_mint","7d7ed6864de5bc59":"admin_cto","08d960e79068c005":"admin_set_idl_authority","d10b7357d5177ccc":"admin_update_token_incentives","66063d1201daebea":"buy","c2ab1c46684d5b2f":"buy_exact_quote_in_v2","e1f7501ed5b38488":"buy_exact_quote_in_v3","38fc74089edfcd5f":"buy_exact_sol_in","b817ee6167c5d33d":"buy_v2","07051dc4f5176550":"buy_v3","253a237ebe35e4c5":"claim_cashback","7af3cc415e741d37":"claim_cashback_v2","1004471ccc01281b":"claim_token_incentives","f945a4da9667548a":"close_user_volume_accumulator","1416567bc61cdb84":"collect_creator_fee","cf118af204221338":"collect_creator_fee_v2","181ec828051c0777":"create","d6904cec5f8b31b4":"create_v2","a572670079cef751":"distribute_creator_fees","ffcb134ff444089f":"distribute_creator_fees_v2","623691610246ad2b":"distribute_fee_to_holders","ea66c2cb96483ee5":"extend_account","75e17fca865f4423":"get_minimum_distributable_fee","5e06ca73ff60e8b7":"init_user_volume_accumulator","afaf6d1f0d989bed":"initialize","ef49f5add1b15442":"initialize_quote_control","9beae792ec9ea21e":"migrate","577c34bf3426d6e8":"migrate_bonding_curve_creator","bbcb121fceedfe29":"migrate_v2","e19a7516d756f667":"multi_hop_curve_swap","df07fd1a51a5daa6":"remove_quote_control_mint","b141df2658d19e9b":"remove_quote_mint","33e685a4017f83ad":"sell","5df6823ce7e940b2":"sell_v2","1c92de7726c469d5":"sell_v3","44fb955975104780":"set_block0_tax_bps","fe94ff70cf8eaaa5":"set_creator","209a98db8e6cdaa5":"set_max_curve_depth","3da9bcbf99952a61":"set_mayhem_virtual_params","8a60aed93055c5f6":"set_metaplex_creator","1beab2349302bb8d":"set_params","3e4fa1d3a5aad6d2":"set_quote_control_admin","74dc6b53bf2c2049":"set_quote_control_mint_reserves","a1c3dea5e165c03e":"set_quote_control_reserves_admin","6faca2e87259d58e":"set_reserved_fee_recipients","6587bf6809581460":"set_virtual_quote_reserves","20f6bf3408c949ba":"sweep_creator_fee","0830be07b644b7e5":"sweep_protocol_fee","561fc057a3574fee":"sync_user_volume_accumulator","7367e0ffbd5956c3":"toggle_cashback_enabled","1cffe6f0ac6bcbab":"toggle_create_v2","01096fd0641fffa3":"toggle_mayhem_mode","fbe0ab92a01a71e9":"update_buyback_config","3dafa0f9424288af":"update_creator_fee_config","e3b54ac4d01561d5":"update_global_authority","e1fc4204c723ec10":"update_holder_reward_config"}
EV={"a4af574a582d213e":"AddQuoteControlMintEvent","6e7ce262aaff1178":"AdminCtoEvent","f53b46224bb96d5c":"AdminSetIdlAuthorityEvent","93fa6c78f71d43de":"AdminUpdateTokenIncentivesEvent","e2d6f62107f293e5":"ClaimCashbackEvent","4facf631cd5bcee8":"ClaimTokenIncentivesEvent","929fbdac925838f4":"CloseUserVolumeAccumulatorEvent","7a027f010ebf0caf":"CollectCreatorFeeEvent","5f72619cd42e9808":"CompleteEvent","bde95db95c94ea94":"CompletePumpAmmMigrationEvent","1b72a94ddeeb6376":"CreateEvent","a537817004b3ca28":"DistributeCreatorFeesEvent","e3bed7ceb0b4a584":"DistributeFeeToHoldersEvent","6161d7905d92167c":"ExtendAccountEvent","86240d48e86582d8":"InitUserVolumeAccumulatorEvent","9ba768dcd56cf303":"MigrateBondingCurveCreatorEvent","a8d884efebb63134":"MinimumDistributableFeeEvent","6fb06d8b316cd5fb":"PostCompleteBuyEvent","2e21568600d5d130":"RemoveQuoteControlMintEvent","2bbcfa12dd4bbb5f":"ReservedFeeRecipientsEvent","ed347b25f5fb48d2":"SetCreatorEvent","8ecb06207f69bfa2":"SetMetaplexCreatorEvent","dfc39ff63e308f83":"SetParamsEvent","4af88d45ca511ef7":"SetQuoteControlAdminEvent","a943276d6686b6e8":"SetQuoteControlMintReservesEvent","43fbb3b6575ca921":"SetQuoteControlReservesAdminEvent","742b4dbd117a482b":"SweepBondingCurveFeeEvent","c57aa77c74515bff":"SyncUserVolumeAccumulatorEvent","bddb7fd34ee661ee":"TradeEvent","98c67c7c6af67fbf":"UpdateCreatorFeeConfigEvent","b6c3892a23cecff7":"UpdateGlobalAuthorityEvent","757be4b6a1a8dcd6":"UpdateMayhemVirtualParamsEvent"}
IDL_BLOB="62c20458667fe0f1e86bebb683ecb39984dd60b0"
def b58decode(s):
    if not isinstance(s,str) or len(s)>20000:return None
    n=0
    try:
        for c in s:n=n*58+ALPHABET.index(c)
    except ValueError:return None
    return b"\0"*(len(s)-len(s.lstrip("1")))+n.to_bytes((n.bit_length()+7)//8,"big")
def env_key(path):
    if "HELIUS_API_KEY" in os.environ:key=os.environ["HELIUS_API_KEY"]
    else:
        key=""
        for line in path.read_text().splitlines():
            line=line.strip()
            if line.startswith("HELIUS_API_KEY="):key=line.split("=",1)[1].strip().strip('"').strip("'")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}",key):raise ValueError("HELIUS_API_KEY missing or invalid")
    return key
def classify(w):
    if not w["coherentOtherReserves"]:return "PRIOR_PRICE_OR_RESERVE_MISMATCH"
    if int(w["residualRaw"][1])==0:return "ZERO_RESIDUAL_CONTROL"
    return "NONZERO_RESIDUAL"
def choose(witnesses,limit):
    groups=collections.defaultdict(list)
    for w in witnesses:groups[(classify(w),w["quoteSymbol"],w["side"])].append(w)
    for v in groups.values():v.sort(key=lambda w:(-abs(int(w["residualRaw"][1])),w["receiptId"]))
    selected=[];seen=set()
    # round robin across controls, mismatches and both quote assets;
    # avoid duplicate signature requests, prefer distinct token per cohort.
    while len(selected)<limit and any(groups.values()):
        for k in sorted(groups):
            if len(selected)>=limit:break
            while groups[k]:
                w=groups[k].pop(0)
                if w["signature"] in seen:continue
                seen.add(w["signature"]);selected.append(w);break
    return selected
def choose_holdout(witnesses,limit,excluded_signatures,development_mints):
    """Frozen selection: stratified by asset/side/cohort, hash ordering,
    prefer mints absent from development and not yet selected."""
    groups=collections.defaultdict(list)
    for w in witnesses:
        if w["signature"] not in excluded_signatures:
            groups[(w["quoteSymbol"],w["side"],classify(w))].append(w)
    def rank(w):
        return hashlib.sha256(("RUST.7M.HOLDOUT.V1:"+w["signature"]).encode()).hexdigest()
    selected=[];seen=set(excluded_signatures);mints=set(development_mints)
    while len(selected)<limit:
        before=len(selected)
        for k in sorted(groups):
            if len(selected)>=limit:break
            candidates=[w for w in groups[k] if w["signature"] not in seen]
            if not candidates:continue
            w=min(candidates,key=lambda w:(w["mint"] in mints,rank(w),w["eventKey"]))
            selected.append(w);seen.add(w["signature"]);mints.add(w["mint"])
        if len(selected)==before:break
    return selected

def inspect(tx,w):
    if tx.get("slot")!=w["slot"] or tx.get("transaction",{}).get("signatures",[None])[0]!=w["signature"]:
        return {"status":"IDENTITY_MISMATCH"}
    meta=tx.get("meta")
    if not isinstance(meta,dict) or "err" not in meta or meta["err"] is not None:return {"status":"FAILED_OR_UNVERIFIED"}
    instructions=[];counts=collections.Counter()
    def scan(ix,outer,inner):
        program=ix.get("programId")
        data=b58decode(ix.get("data"))
        if program!=PUMP:
            if isinstance(program,str):counts["otherProgram:"+program]+=1
            return
        if data is None or len(data)<8:
            counts["pumpUnparsed"]+=1;return
        cpi=data.startswith(CPI)
        payload=data[8:] if cpi else data
        name=(EV if cpi else IX).get(payload[:8].hex(),"UNKNOWN")
        counts[("event:" if cpi else "instruction:")+name]+=1
        entry={"outerIndex":outer,"innerIndex":inner,"stackHeight":ix.get("stackHeight"),
               "name":name,"kind":"EVENT_CPI" if cpi else "INSTRUCTION","discriminatorHex":payload[:8].hex(),
               "payloadBytes":len(payload),"accounts":ix.get("accounts")}
        if cpi and name=="UpdateMayhemVirtualParamsEvent":
            entry["payloadHex"]=payload.hex()
        instructions.append(entry)
    message=tx.get("transaction",{}).get("message",{})
    for i,ix in enumerate(message.get("instructions",[]) or []):scan(ix,i,None)
    groups=meta.get("innerInstructions")
    for group in groups or []:
        for j,ix in enumerate(group.get("instructions",[]) or []):scan(ix,group.get("index"),j)
    logs=meta.get("logMessages")
    for line in logs or []:
        if "SetMayhemVirtualParams" in line:counts["unscopedAdjustmentLogMarker"]+=1
    return {"status":"SUCCESS","innerInstructionsAvailable":isinstance(groups,list),"logsAvailable":isinstance(logs,list),
            "logsTruncated":any("log truncated" in l.lower() for l in logs or []),
            "counts":dict(counts),"pumpInstructions":instructions}
def fetch(key,sig,index):
    body=json.dumps({"jsonrpc":"2.0","id":index,"method":"getTransaction","params":[sig,{"encoding":"jsonParsed","commitment":"confirmed","maxSupportedTransactionVersion":1}]}).encode()
    url="https://mainnet.helius-rpc.com/?"+urllib.parse.urlencode({"api-key":key})
    req=urllib.request.Request(url,data=body,headers={"Content-Type":"application/json"})
    # Do not follow redirects with the credential-bearing URL.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as res:
            raw=res.read(8*1024*1024+1)
        if len(raw)>8*1024*1024:return "RESPONSE_TOO_LARGE",None
        v=json.loads(raw)
        if v.get("id")!=index:return "RPC_ID_MISMATCH",None
        if "error" in v:return "RPC_ERROR_"+str(v["error"].get("code","UNKNOWN")),None
        return ("SUCCESS",v["result"]) if isinstance(v.get("result"),dict) else ("NOT_AVAILABLE",None)
    except urllib.error.HTTPError as e:return "HTTP_"+str(e.code),None
    except (OSError,ValueError,TypeError):return "TRANSPORT_OR_RESPONSE_ERROR",None
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--mayhem",type=Path,required=True)
    p.add_argument("--output-dir",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--limit",type=int,default=12)
    p.add_argument("--exclude-probe",type=Path,action="append",default=[],help="Prior probe directories; freeze model, exclude all attempted signatures and prefer unseen mints")
    args=p.parse_args()
    if not 1<=args.limit<=24:p.error("request cap must be 1-24")
    if args.output_dir.exists() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output directory")
    items,s=m.a.read_report(args.research);report=json.loads(args.mayhem.read_text())
    if report["phase"]!="RUST.7M.1-2" or not report["passed"] or (report["projectionCursor"],report["asOfMs"],report["tradeRowsCompared"])!=(s["projectionCursor"],s["asOfMs"],s["tradeRows"]):raise ValueError("snapshot mismatch")
    witnesses=report["zeroFeeTransitionWitnesses"]
    if not witnesses or len(witnesses)>200000:raise ValueError("invalid witness population")
    with sqlite3.connect(m.a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5) as db:
        db.execute("PRAGMA query_only=ON")
        for w in witnesses:
            r=db.execute("SELECT e.signature,t.receipt_id,t.mint,t.slot,t.wallet,t.quote_symbol,t.side,t.base_raw,t.quote_raw FROM trade t JOIN event e ON e.key=t.key WHERE t.key=?",(w["eventKey"],)).fetchone()
            if r is None or tuple(r[1:])!=(w["receiptId"],w["mint"],w["slot"],w["user"],w["quoteSymbol"],w["side"],w["baseRaw"],w["quoteRaw"]) or w["user"]!=m.AUTHORITY:raise ValueError("trade witness mismatch")
            w["signature"]=r[0]
    excluded=set();development_mints=set();prior_probes=[]
    for path in args.exclude_probe:
        raw=(path/"summary.json").read_bytes()
        prior=json.loads(raw)
        if prior["phase"]!="RUST.7M.4-RPC" or prior["sourceCursor"]!=s["projectionCursor"] or prior["idlBlob"]!=IDL_BLOB:
            raise ValueError("excluded probe source mismatch")
        if not 1<=len(prior["results"])<=24 or prior["requestsAttempted"]!=len(prior["results"]):
            raise ValueError("invalid excluded probe")
        for row in prior["results"]:
            excluded.add(row["signature"]);development_mints.add(row["mint"])
        prior_probes.append({"summarySha256":hashlib.sha256(raw).hexdigest(),"requestsAttempted":len(prior["results"])})
    selected=choose_holdout(witnesses,args.limit,excluded,development_mints) if args.exclude_probe else choose(witnesses,args.limit)
    if len(selected)!=args.limit:raise ValueError("insufficient distinct eligible signatures; no requests made")
    key=env_key(args.env)
    args.output_dir.mkdir(parents=True,exist_ok=False)
    rows=[];counts=collections.Counter();program_counts=collections.Counter()
    for i,w in enumerate(selected,1):
        status,tx=fetch(key,w["signature"],i)
        row={"eventKey":w["eventKey"],"signature":w["signature"],"slot":w["slot"],"mint":w["mint"],
             "quoteSymbol":w["quoteSymbol"],"side":w["side"],"cohort":classify(w),"fetchStatus":status}
        if tx is not None:
            raw=json.dumps(tx,sort_keys=True,separators=(",",":")).encode()
            row["transactionSha256"]=hashlib.sha256(raw).hexdigest()
            (args.output_dir/f"transaction-{i:02d}.json").write_bytes(raw)
            row["inspection"]=inspect(tx,w)
            program_counts.update(row["inspection"].get("counts",{}))
            counts["inspection:"+row["inspection"]["status"]]+=1
        counts[status]+=1;rows.append(row)
        # No retries, no concurrent requests, no fallback provider.
        if status in ("HTTP_429","HTTP_401","HTTP_403"):break
        if i<len(selected):time.sleep(0.25)
    out={"phase":"RUST.7M.4-RPC","requestLimit":args.limit,"requestsAttempted":len(rows),"selected":len(selected),
         "sourceCursor":s["projectionCursor"],"idlBlob":IDL_BLOB,"counts":dict(counts),"nativeInstructionCounts":dict(program_counts),
         "selectionMode":"HASH_STRATIFIED_HOLDOUT_V1" if args.exclude_probe else "DEVELOPMENT_EXTREMES_V1",
         "excludedProbes":prior_probes,"excludedSignatureCount":len(excluded),
         "selectedDistinctMints":len({w["mint"] for w in selected}),
         "selectedUnseenDevelopmentMints":len({w["mint"] for w in selected}-development_mints) if args.exclude_probe else None,
         "selectedCohorts":[{"quoteSymbol":k[0],"side":k[1],"cohort":k[2],"count":n} for k,n in sorted(collections.Counter((w["quoteSymbol"],w["side"],classify(w)) for w in selected).items())],
         "results":rows,"coverageComplete":False,"reserveAdjustmentVerified":False,"executionReady":False,
         "limitations":["Targeted discrepancy/control sample, not population coverage. Confirmed transaction data from existing Helius RPC.",
                        "Instruction/event presence is not proof of exact reserve adjustment or invocation success. No account snapshot reconstruction.",
                        "Raw transactions saved outside canonical storage; no new decoder projection or execution."]}
    (args.output_dir/"summary.json").write_text(json.dumps(out,indent=2))
    print(json.dumps({k:v for k,v in out.items() if k!="results"},indent=2))
    return 0 if counts["inspection:SUCCESS"]>0 else 1
if __name__=="__main__":raise SystemExit(main())
