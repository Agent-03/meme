#!/usr/bin/env python3
"""B.3 direct v2 swap simulation candidates. No real keys, signing, or submission."""
import argparse
import base64
import collections
import importlib.util
import json
from pathlib import Path
import struct
import urllib.request
import urllib.parse
import urllib.error

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("getter",HERE/"category4-fee-getter.py")
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
m=g.m;a=g.a;n=m.n
SCHEMA=json.loads((HERE.parent/"rust/decoder/category4-swap-instructions.json").read_text())
EVENT_REGISTRY=json.loads((HERE.parent/"rust/decoder/schema.json").read_text())
EVENTS=EVENT_REGISTRY["schemas"]["pumpswap"]
EVENT_BLOB=EVENT_REGISTRY["blobs"]["pumpswap"]
OPAQUE_LAYOUT="AUDIT_OBSERVED_OPAQUE_TAIL_8"
OPAQUE_LENGTHS={"BuyEvent":{497,500,508,512,515},"SellEvent":{449}}
ZERO="11111111111111111111111111111111"
SYSTEM=ZERO
MAX=2**64-1
NAMES=("buy_v2","sell_v2","buy_exact_quote_in_v2")
CAP=2
STOP={"HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"}
def load_event(payload):
    for name in ("BuyEvent","SellEvent"):
        layout=EVENTS[name]
        if payload[:8]!=bytes(layout["discriminator"]):continue
        r=m.Reader(payload);r.take(8);fields={}
        try:
            for k,t in layout["fields"]:
                if t=="string":
                    size=r.read("u32")
                    if size>1024:return None
                    fields[k]=r.take(size).decode("utf-8")
                else:fields[k]=r.read(t)
            tail=payload[r.i:]
            if tail and (len(tail)!=8 or len(payload) not in OPAQUE_LENGTHS[name]):return None
        except (ValueError,UnicodeError):return None
        return name,fields,{"schemaBlob":EVENT_BLOB,"layout":OPAQUE_LAYOUT if tail else None,"opaqueTailHex":tail.hex() if tail else None}
    return None
def template(tx,w):
    if not a.rpc.identity(tx,w["signature"],w["slot"]):return None
    seq=n.flatten(tx)
    if seq is None:return None
    matches=[x for x in seq if x["payload"]==n.CPI+bytes.fromhex(w["payload"])]
    if len(matches)!=1:return None
    link=n.scope(seq,matches[0])
    if link is None:return None
    p,_=link;name=p["name"]
    if name not in NAMES or (name=="sell_v2")!=(w["side"]=="sell") or len(p["payload"])!=24:return None
    roles=SCHEMA["instructions"][name]["accounts"];keys=p["ix"].get("accounts")
    if not isinstance(keys,list) or len(keys)!=len(roles) or len(set(keys))!=len(keys) or not all(a.key(k) for k in keys):return None
    k=dict(zip((r["name"] for r in roles),keys));f=w["fields"]
    if any(k[r["name"]]!=r["address"] for r in roles if r["address"]):return None
    if any(k[x]!=v for x,v in (("pool",w["pool"]),("user",f["user"]),("base_mint",w["mint"]),("quote_mint",w["quoteMint"]),("user_base_token_account",f["user_base_token_account"]),("user_quote_token_account",f["user_quote_token_account"]))):return None
    if k["global_config"]!=m.pda(m.AMM,b"global_config") or k["fee_config"]!=m.pda(m.FEE,b"fee_config",n.decode(m.AMM)):return None
    if k["user_volume_accumulator"]!=m.pda(m.AMM,b"user_volume_accumulator",n.decode(k["user"])) or k["event_authority"]!=m.pda(m.AMM,b"__event_authority"):return None
    return {"instruction":name,"roles":k,"originalArgs":list(struct.unpack("<QQ",p["payload"][8:]))}
def token_details(v,mint,quote=False):
    # Stablecoin mint/freeze authorities are a distinct issuer risk, not an
    # automatic transfer-fee extension. Only canonical USDC gets this screen.
    authority=not mint["mintAuthorityPresent"] and not mint["freezeAuthorityPresent"]
    extensions=all(x["type"]==7 and x["bytes"]==0 for x in v["extensions"]) and all((x["type"]==18 and x["bytes"]==64) or (x["type"]==19 and x["bytes"]>=64) for x in mint["extensions"])
    return {"sameTokenProgram":v["ownerProgram"]==mint["ownerProgram"],"authorityFree":authority,"knownExtensionsOnly":extensions,
            "noDelegateOrCloseAuthority":not v["delegatePresent"] and not v["closeAuthorityPresent"],
            "nativeFlagCorrect":v["nativeReservePresent"]==quote}
def account_screen(v,mint,native,issuer_allowed):
    checks=token_details(v,mint,native)
    return all(value for key,value in checks.items() if key!="authorityFree") and (checks["authorityFree"] or issuer_allowed and mint["ownerProgram"]==m.LEGACY)
def economics(base,raw,offset,supply,tiers,amount,buy,creator):
    if min(base,raw,supply,amount)<=0 or not 0<raw+offset<=MAX or amount>MAX or not 0<base<=MAX:return None
    y=raw+offset
    cap=y*supply//base
    r=g.tier(tiers,cap)["fees"];rr=[r[k] for k in g.RATE_KEYS]
    if creator==ZERO:rr[2]=0
    if buy:
        if amount>=base:return None
        gross=(y*amount+base-amount-1)//(base-amount)
    else:
        gross=y*amount//(base+amount)
    fees=[(gross*x+9999)//10000 for x in rr]
    payment=gross+sum(fees) if buy else gross-sum(fees)
    if not 0<gross<=MAX or not 0<payment<=MAX or not buy and gross>raw:return None
    return {"baseAmount":amount,"gross":gross,"rates":rr,"fees":fees,"payment":payment,"marketCapRaw":str(cap)}
def message_keys(t):
    roles=SCHEMA["instructions"][t["instruction"]]["accounts"];k=t["roles"];payer=k["user"]
    rw=[k[r["name"]] for r in roles if r["writable"] and k[r["name"]]!=payer]
    ro=[k[r["name"]] for r in roles if not r["writable"]]
    keys=[payer]+rw+ro
    if len(set(keys))!=len(keys) or len(keys)>32 or m.AMM not in ro or any(not a.key(x) for x in keys):raise ValueError("invalid simulation keys")
    return keys,len(ro)
def wire(t,amount,limit):
    # ONLY a zero-signature, zero-blockhash simulation message. No signed
    # transaction, exported wire, or sendTransaction code path.
    name=t["instruction"];roles=SCHEMA["instructions"][name]["accounts"];k=t["roles"]
    if name not in ("buy_v2","sell_v2") or not 0<amount<=MAX or not 0<=limit<=MAX:raise ValueError("unsupported simulation")
    keys,readonly=message_keys(t)
    data=bytes(SCHEMA["instructions"][name]["discriminator"])+struct.pack("<QQ",amount,limit)
    msg=bytes([1,0,readonly])+g.shortvec(len(keys))+b"".join(n.decode(x) for x in keys)+bytes(32)
    msg+=bytes([1,keys.index(m.AMM)])+g.shortvec(len(roles))+bytes(keys.index(k[r["name"]]) for r in roles)+g.shortvec(len(data))+data
    return base64.b64encode(bytes([1])+bytes(64)+msg).decode()
POST_ROLES=("pool","pool_base_token_account","pool_quote_token_account","user_base_token_account","user_quote_token_account","buyback_fee_recipient","global_config","fee_config","base_mint","quote_mint")
def post_keys(t):
    keys=[t["roles"][r] for r in POST_ROLES]
    message,_=message_keys(t)
    if len(set(keys))!=len(keys) or not set(keys)<=set(message):raise ValueError("post account set not in message")
    return keys
def simulation_request(encoded,keys,slot,index):
    opts={"encoding":"base64","commitment":"confirmed","sigVerify":False,"replaceRecentBlockhash":True,"minContextSlot":slot,"innerInstructions":True}
    if keys:opts["accounts"]={"encoding":"base64","addresses":keys}
    return {"jsonrpc":"2.0","id":index,"method":"simulateTransaction","params":[encoded,opts]}
def rpc_error(error,secret,encoded):
    # Retain diagnostic text without leaking credentials or serialized messages.
    error=error if isinstance(error,dict) else {}
    msg=str(error.get("message",""))
    for value in (secret,encoded,urllib.parse.quote(secret,safe=""),urllib.parse.quote_plus(secret)):
        if value:msg=msg.replace(value,"[redacted]")
    return {"code":error.get("code"),"message":msg[:500]}
def simulate(secret,encoded,keys,slot,index):
    body=json.dumps(simulation_request(encoded,keys,slot,index)).encode()
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    req=urllib.request.Request("https://mainnet.helius-rpc.com/?"+urllib.parse.urlencode({"api-key":secret}),data=body,headers={"Content-Type":"application/json"})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=20) as res:raw=res.read(4*1024*1024+1)
        if len(raw)>4*1024*1024:return "RESPONSE_TOO_LARGE",None
        v=json.loads(raw)
        if v.get("id")!=index:return "RPC_ID_MISMATCH",None
        if "error" in v:
            err=rpc_error(v["error"],secret,encoded)
            return "RPC_ERROR_"+str(err["code"]),{"rpcError":err}
        return ("SUCCESS",v["result"]) if isinstance(v.get("result"),dict) else ("INVALID_RESULT",None)
    except urllib.error.HTTPError as e:return "HTTP_"+str(e.code),None
    except (ValueError,TypeError,OSError):return "TRANSPORT_OR_RESPONSE_ERROR",None
def log_payloads(logs):
    # Require a balanced, successful AMM invocation. Missing logs cannot
    # establish execution scope, even when the RPC provides inner instructions.
    if not isinstance(logs,list) or len(logs)>2048:return None
    stack=[];events=[];roots=[]
    for line in logs:
        if not isinstance(line,str):return None
        if line.startswith("Program ") and " invoke [" in line:
            p=line.split(" ");stack.append(p[1])
            if len(stack)==1:roots.append(p[1])
        elif line.startswith("Program ") and line.endswith(" success"):
            p=line.split(" ")[1]
            if not stack or stack.pop()!=p:return None
        elif line.startswith("Program ") and " failed:" in line:return None
        elif line.startswith("Program data: ") and stack and stack[-1]==m.AMM:
            try:b=base64.b64decode(line[14:],validate=True)
            except ValueError:return None
            if b[:8] in (bytes(EVENTS["BuyEvent"]["discriminator"]),bytes(EVENTS["SellEvent"]["discriminator"])):
                if load_event(b) is None:return None
                events.append(b)
    return events if not stack and roots==[m.AMM] else None
def event_from_logs(logs):
    events=log_payloads(logs)
    return load_event(events[0]) if events is not None and len(events)==1 else None
def simulation_event(t,v):
    logs=log_payloads(v.get("logs"))
    if logs is None or len(logs)>1:return None
    groups=v.get("innerInstructions")
    if groups is None:
        return (load_event(logs[0]),"SCOPED_LOG_ONLY") if len(logs)==1 else None
    if not isinstance(groups,list) or len(groups)>1:return None
    keys,_=message_keys(t);events=[]
    for group in groups:
        if not isinstance(group,dict) or group.get("index")!=0 or not isinstance(group.get("instructions"),list):return None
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
            payload=data[len(n.CPI):]
            if payload[:8] not in (bytes(EVENTS["BuyEvent"]["discriminator"]),bytes(EVENTS["SellEvent"]["discriminator"])):continue
            if ix.get("stackHeight")!=2 or load_event(payload) is None:return None
            events.append(payload)
    if len(events)>1 or logs and events and logs!=events:return None
    if events:return load_event(events[0]),"DIRECT_CPI_AND_LOG" if logs else "DIRECT_CPI"
    return (load_event(logs[0]),"SCOPED_LOG_ONLY") if len(logs)==1 else None
ATA_PROGRAM="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
def recipient_account(key,account,quote,program,wallets):
    if program not in (m.LEGACY,m.TOKEN22) or not isinstance(wallets,list) or len(wallets)!=8:raise ValueError("invalid buyback configuration")
    if not isinstance(account,dict) or account.get("owner")!=program:raise ValueError("buyback token program mismatch")
    raw=m.raw_account(account,program)
    if len(raw)<165:raise ValueError("buyback token account truncated")
    owner=m.b58(raw[32:64])
    if owner==ZERO or owner not in wallets:raise ValueError("buyback token authority not in config")
    expected=m.pda(ATA_PROGRAM,n.decode(owner),n.decode(program),n.decode(quote))
    if key!=expected:raise ValueError("buyback ATA derivation mismatch")
    parsed=m.vault(account,quote,owner)
    if parsed["nativeReservePresent"]!=(quote==m.SOL) or parsed["delegatePresent"] or parsed["closeAuthorityPresent"]:raise ValueError("buyback account state unsupported")
    if any(x["type"]!=7 or x["bytes"]!=0 for x in parsed["extensions"]):raise ValueError("buyback extension unsupported")
    return {"wallet":owner,"tokenAccount":key,"tokenProgram":program,"amountRaw":parsed["amountRaw"]}
def context(t,result,extra):
    k=t["roles"];keys=list(k.values())+extra
    slot=result.get("context",{}).get("slot");values=result.get("value")
    if type(slot)!=int or not isinstance(values,list) or len(values)!=len(keys):raise ValueError("bad account context")
    by=dict(zip(keys,values))
    w={"pool":k["pool"],"mint":k["base_mint"],"quoteMint":k["quote_mint"],"slot":slot,"baseVault":k["pool_base_token_account"],"quoteVault":k["pool_quote_token_account"]}
    capture_keys=m.request_keys(w)
    cap={"context":{"slot":slot},"value":[by[x] for x in capture_keys]}
    ins=m.inspect(w,capture_keys,cap);p=ins["accounts"]
    if not ins["allAccountsParsed"] or not ins["poolIdentityBound"] or not ins["mintVaultProgramAgreement"] or ins["counterCandidate"] is None:raise ValueError("pool/config state unavailable")
    if p["baseVault"]["ownerProgram"]!=k["base_token_program"] or p["quoteVault"]["ownerProgram"]!=k["quote_token_program"]:raise ValueError("token program mismatch")
    f=p["pool"]["fields"];q=k["quote_mint"];gm=p["globalConfig"]["fields"]
    if f["is_mayhem_mode"] or f["is_cashback_coin"] or f["is_holder_reward"] or f["can_edit_creator_fee"] or f["creator_fee_bps"]!=0 or gm["disable_flags"]&24:raise ValueError("special/disabled pool")
    recipient=recipient_account(k["buyback_fee_recipient"],by[k["buyback_fee_recipient"]],q,k["quote_token_program"],gm["buyback_fee_recipients"])
    userb=m.vault(by[k["user_base_token_account"]],k["base_mint"],k["user"])
    userq=m.vault(by[k["user_quote_token_account"]],q,k["user"])
    checks={"buybackRecipient":recipient}
    for label,v,mi,na,issuer in (("baseVault",p["baseVault"],p["baseMint"],False,False),("quoteVault",p["quoteVault"],p["quoteMint"],q==m.SOL,q==m.USDC),("userBase",userb,p["baseMint"],False,False),("userQuote",userq,p["quoteMint"],q==m.SOL,q==m.USDC)):
        checks[label]=token_details(v,mi,na)
        if not account_screen(v,mi,na,issuer):raise ValueError("token screen: "+label)
    if p["quoteMint"]["decimals"]!=(9 if q==m.SOL else 6):raise ValueError("quote decimals")
    return slot,by,ins,userb,userq,checks
def compare(t,pre,post,pred):
    k=t["roles"];slot,by,ins,ub,uq,prechecks=pre
    v=post.get("value",{});ss=post.get("context",{}).get("slot")
    if not isinstance(v,dict) or "err" not in v or v["err"] is not None:return {"status":"SIMULATION_REJECTED","slot":ss,"error":v.get("err") if isinstance(v,dict) else None,"logs":(v.get("logs") or [])[-12:] if isinstance(v,dict) else []}
    e=simulation_event(t,v)
    if e is None:return {"status":"SIMULATION_EVENT_UNAVAILABLE","slot":ss}
    (name,f,layout),event_source=e;buy=t["instruction"]=="buy_v2"
    p=ins["accounts"];pf=p["pool"]["fields"];x=int(p["baseVault"]["amountRaw"]);y=int(p["quoteVault"]["amountRaw"])
    keys=post_keys(t);vals=v.get("accounts")
    if not isinstance(vals,list) or len(vals)!=len(keys):return {"status":"POST_ACCOUNTS_UNAVAILABLE","slot":ss}
    after=dict(zip(keys,vals))
    try:
        pp=m.config(after[k["pool"]],"Pool",m.AMM)["fields"]
        b=m.vault(after[k["pool_base_token_account"]],k["base_mint"],k["pool"])
        q=m.vault(after[k["pool_quote_token_account"]],k["quote_mint"],k["pool"])
        userb=m.vault(after[k["user_base_token_account"]],k["base_mint"],k["user"])
        userq=m.vault(after[k["user_quote_token_account"]],k["quote_mint"],k["user"])
        recipient=recipient_account(k["buyback_fee_recipient"],after[k["buyback_fee_recipient"]],k["quote_mint"],k["quote_token_program"],p["globalConfig"]["fields"]["buyback_fee_recipients"])
        config_equal=all(m.raw_account(after[k[z]])==m.raw_account(by[k[z]]) and after[k[z]]["owner"]==by[k[z]]["owner"] for z in ("global_config","fee_config","base_mint","quote_mint"))
    except (ValueError,KeyError,TypeError,AttributeError) as err:return {"status":"POST_ACCOUNT_DECODE_FAILED","reason":str(err),"slot":ss}
    amount=pred["baseAmount"];lp,protocol,creator=pred["fees"];sgn=1 if buy else -1
    bb=f["buyback_fee"];dp=protocol-bb;dc=creator
    # The buyback amount is native-observed, NOT independently predicted.
    # Counter/vault parity below is conditional on this observed allocation.
    checks={"sameSlot":ss==slot,"configMintBytesUnchanged":config_equal,"eventKind":name==("BuyEvent" if buy else "SellEvent"),
        "eventIdentities":all(f[j]==k[z] for j,z in (("pool","pool"),("user","user"),("user_base_token_account","user_base_token_account"),("user_quote_token_account","user_quote_token_account"))),
        "preReserves":(f["pool_base_token_reserves"],f["pool_quote_token_reserves"],f["virtual_quote_reserves"])==(x,y,pf["virtual_quote_reserves"]),
        "preUserBalances":(f["user_base_token_reserves"],f["user_quote_token_reserves"])==(int(ub["amountRaw"]),int(uq["amountRaw"])),
        "supply":f["base_supply"]==int(p["baseMint"]["supplyRaw"]),"creatorIdentity":f["coin_creator"]==pf["coin_creator"],
        "retainedMode":f["protocol_fee_recipient"]==ZERO and f["cashback"]==0 and f["holder_rewards"]==0 and 0<=bb<=protocol,
        "feeRates":[f[z] for z in ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")]==pred["rates"],
        "feeAmounts":[f[z] for z in ("lp_fee","protocol_fee","coin_creator_fee")]==pred["fees"],
        "baseAmount":f["base_amount_out" if buy else "base_amount_in"]==amount,
        "gross":f["quote_amount_in" if buy else "quote_amount_out"]==pred["gross"],
        "payment":f["user_quote_amount_in" if buy else "user_quote_amount_out"]==pred["payment"],
        "userTokenDeltas":int(userb["amountRaw"])-int(ub["amountRaw"])==sgn*amount and int(userq["amountRaw"])-int(uq["amountRaw"])==-sgn*pred["payment"],
        "poolBaseDelta":int(b["amountRaw"])-x==-sgn*amount,
        "buybackRecipientDeltaConditional":int(recipient["amountRaw"])-int(prechecks["buybackRecipient"]["amountRaw"])==bb,
        "poolQuoteDeltaConditional":int(q["amountRaw"])-y==sgn*pred["payment"]-bb,
        "counterDeltaConditional":pp["protocol_fees"]-pf["protocol_fees"]==dp and pp["creator_fees"]-pf["creator_fees"]==dc and pp["virtual_quote_reserves"]-pf["virtual_quote_reserves"]==-dp-dc}
    exact=all(checks.values())
    status=("MATCHED_STATE_KNOWN_FIELDS_ONLY" if layout["opaqueTailHex"] is not None else "MATCHED_STATE_SWAP_CANDIDATE") if exact else "SWAP_UNRECONCILED"
    return {"status":status,"slot":ss,"checks":checks,"knownEconomicsExact":exact,
            "eventLayout":layout,"eventSource":event_source,"eventLayoutFullyDecoded":layout["opaqueTailHex"] is None,
            "nativeEvent":f,"observedBuybackRaw":str(bb),"buybackIndependentVerified":False,
            "allTransactionCostsVerified":False}
def candidate(row,cursor,preferred=None):
    key,sig,slot,rid,body,mint,pool,side,quote=row
    if type(rid)!=int or rid>cursor:return None,"AFTER_CURSOR"
    if type(slot)!=int or slot<=0 or len(n.decode(sig))!=64:return None,"SIGNATURE_OR_SLOT"
    if side not in ("buy","sell") or quote not in ("SOL","USDC"):return None,"SIDE_OR_QUOTE"
    q=m.SOL if quote=="SOL" else m.USDC
    if preferred is not None and (pool,mint,q)!=(preferred["pool"],preferred["mint"],preferred["quoteMint"]):return None,"PREFERRED_IDENTITY"
    try:
        b=json.loads(body);f=b["fields"]
        if f.get("pool")!=pool:return None,"EVENT_POOL_IDENTITY"
        if side=="buy" and f.get("ix_name") not in ("buy_v2","buy_exact_quote_in_v2"):return None,"BUY_INSTRUCTION"
        if f.get("protocol_fee_recipient")!=ZERO:return None,"NON_RETAINED_ROUTE"
        payload=b.get("payload")
        if not isinstance(payload,str) or not payload or len(payload)>8192:return None,"PAYLOAD_UNAVAILABLE"
        parsed=load_event(bytes.fromhex(payload))
        if parsed is None or parsed[0]!=("BuyEvent" if side=="buy" else "SellEvent"):return None,"PINNED_EVENT_LAYOUT"
        if not a.key(mint) or not a.key(pool):return None,"ADDRESS_INVALID"
        # Reproduce the exact Rust NativeEvent representation, including the
        # opaque suffix marker, before using an event as a template witness.
        name,fields,layout=parsed
        if b.get("name")!=name or b.get("program")!="pumpswap" or any(b.get(k)!=val for k,val in layout.items()):return None,"PROJECTED_LAYOUT_MISMATCH"
        normalized={k:str(fields[k]) if ty in ("u64","i64","i128") else fields[k] for k,ty in EVENTS[name]["fields"]}
        if normalized!=f:return None,"PAYLOAD_FIELDS_MISMATCH"
    except (ValueError,TypeError,KeyError,AttributeError):return None,"MALFORMED_EVENT"
    return {"pool":pool,"mint":mint,"quoteMint":q,"side":side,"signature":sig,"slot":slot,"receipt":rid,"key":key,"fields":f,"payload":payload,"eventLayout":layout},None

def selections(db,pools,cursor):
    """Fill at most two candidates per quote/side. Preferred pools first,
    then a bounded recent canonical trade window; no selection by RPC outcome."""
    out=[];seen=set();sizes=collections.Counter();diag=collections.Counter();canonical={}
    def consider(row,source,preferred=None):
        diag[source+":examined"]+=1
        v,reason=candidate(row,cursor,preferred)
        if reason:diag[source+":"+reason]+=1;return
        group=(v["quoteMint"],v["side"])
        if sizes[group]>=CAP:diag[source+":GROUP_FULL"]+=1;return
        if v["signature"] in seen:diag[source+":DUPLICATE_SIGNATURE"]+=1;return
        ident=(v["pool"],v["mint"],v["quoteMint"])
        if ident not in canonical:
            # Avoid repeatedly deriving a PDA for rejected rows.
            canonical[ident]=m.canonical_pool(ident[1],ident[2])==ident[0]
        if not canonical[ident]:diag[source+":NONCANONICAL_POOL"]+=1;return
        seen.add(v["signature"]);sizes[group]+=1
        out.append(v|{"selectionSource":source})
        diag[source+":selected"]+=1
        if v.get("eventLayout",{}).get("opaqueTailHex") is not None:diag[source+":selectedOpaqueTail"]+=1
    cols="t.key,e.signature,t.slot,t.receipt_id,e.body,t.mint,t.pair,t.side,t.quote_symbol"
    for w in pools:
        for side in ("buy","sell"):
            rows=db.execute("SELECT "+cols+""" FROM trade t JOIN event e ON e.key=t.key
                 WHERE t.mint=? AND t.pair=? AND t.side=? AND t.receipt_id<=? AND t.price_kind='AMM_EXECUTION_PRICE'
                 ORDER BY t.slot DESC,t.chain_at DESC,t.receipt_id DESC,t.ordinal DESC LIMIT 512""",
                 (w["mint"],w["pool"],side,cursor)).fetchall()
            diag["preferred:"+("SOL" if w["quoteMint"]==m.SOL else "USDC")+":"+side+":rows"]=len(rows)
            for row in rows:
                consider(row,"preferred",w)
    # Read a hard-bounded recent rowid window, not an unbounded search for a
    # passing result. Later RPC failures never change this frozen selection.
    if len(out)<8:
        last=db.execute("SELECT coalesce(max(rowid),0) FROM trade WHERE receipt_id<=?",(cursor,)).fetchone()[0]
        rows=db.execute("SELECT "+cols+""" FROM trade t JOIN event e ON e.key=t.key
            WHERE t.rowid>? AND t.rowid<=? AND t.receipt_id<=? AND t.price_kind='AMM_EXECUTION_PRICE'
            ORDER BY t.rowid DESC LIMIT 20000""",(max(0,last-20000),last,cursor))
        for row in rows:
            consider(row,"recent")
            if len(out)==8:break
    groups=[{"quote":q,"side":side,"selected":sizes[(mint,side)],"target":CAP}
            for q,mint in (("SOL",m.SOL),("USDC",m.USDC)) for side in ("buy","sell")]
    return out,dict(diag),groups

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--fee-report",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);p.add_argument("--resume-report",type=Path,help="Reuse frozen B.3S templates and inspect saved account state offline before refreshing viable cases");p.add_argument("--selection-report",type=Path,help="Reuse the original empty-run cursor for a reproducible corrected selection");p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    prior=json.loads(args.fee_report.read_text())
    if prior["phase"]!="RUST.4-FULL-B.2" or prior["feeIdlBlob"]!=g.FEE_IDL:raise ValueError("wrong fee report")
    pools=[]
    for c,r in zip(prior["accountCaptures"],prior["results"]):
        if c["historicalAnchor"]!=r["historicalAnchor"] or a.digest(a.h.stable(c["rawResponse"]))!=c["responseSha256"]:raise ValueError("capture mismatch")
        if len(r.get("checks",[]))!=2 or any(z.get("verification",{}).get("status")!="NATIVE_FEE_GETTER_EXACT" or a.digest(a.h.stable(z["rawSimulation"]))!=z["simulationSha256"] for z in r["checks"]):raise ValueError("fee evidence unavailable")
        pools.append(c["historicalAnchor"])
    if len(pools)!=2 or {z["quoteMint"] for z in pools}!={m.SOL,m.USDC}:raise ValueError("need both quote witnesses")
    resumed={}
    if args.resume_report is not None:
        if args.selection_report is not None:raise ValueError("choose one prior report")
        previous=json.loads(args.resume_report.read_text())
        if previous["phase"] not in ("RUST.4-FULL-B.3S","RUST.4-FULL-B.3T") or previous["candidateCount"]!=8 or previous["feeReportSha256"]!=a.digest(args.fee_report.read_bytes()):raise ValueError("wrong resume report")
        rows=[x["witness"] for x in previous["results"]]
        if len(rows)!=8 or a.digest(a.h.stable(rows))!=previous["manifestSha256"]:raise ValueError("resume manifest mismatch")
        cursor=previous["projectionCursor"];checkpoint=previous["checkpointHash"]
        with a.h.readonly(args.directory) as db:
            if a.h.checkpoint(db,cursor)!=checkpoint:raise ValueError("resume checkpoint mismatch")
        selection_diagnostics=previous["selectionDiagnostics"];selection_groups=previous["selectionGroups"]
        resumed={x["witness"]["signature"]:x for x in previous["results"]}
        if len(resumed)!=8:raise ValueError("duplicate resume signature")
    else:
        with a.h.readonly(args.directory) as db:
            cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
            if args.selection_report is not None:
                old=json.loads(args.selection_report.read_text())
                if old["phase"]!="RUST.4-FULL-B.3R" or old["candidateCount"]!=0 or old["feeReportSha256"]!=a.digest(args.fee_report.read_bytes()) or old["projectionCursor"]>cursor:raise ValueError("wrong empty selection report")
                cursor=old["projectionCursor"]
                if a.h.checkpoint(db,cursor)!=old["checkpointHash"]:raise ValueError("selection checkpoint changed")
            checkpoint=a.h.checkpoint(db,cursor)
            rows,selection_diagnostics,selection_groups=selections(db,pools,cursor)
    if len(rows)>8:raise ValueError("sample limit")
    requests=0;stop=None;secret=a.rpc.rpc.env_key(args.env) if args.execute and rows else None;results=[]
    for w in rows:
        entry={"witness":w,"status":"PLAN_ONLY"};results.append(entry)
        cached=resumed.get(w["signature"])
        if cached is not None:
            tx=cached.get("rawTemplateTransaction")
            if not isinstance(tx,dict):entry["status"]="CACHED_TEMPLATE_UNAVAILABLE";continue
            entry["templateReused"]=True
        else:
            if not args.execute or stop:continue
            requests+=1;status,tx=a.rpc.rpc.fetch(secret,w["signature"],requests);entry["status"]=status
            if status in STOP:stop=status
            if status!="SUCCESS":continue
        entry["rawTemplateTransaction"]=tx;t=template(tx,w)
        if t is None:entry["status"]="DIRECT_TEMPLATE_UNAVAILABLE";continue
        # Convert an observed exact-quote v2 account layout into the pinned
        # standard-base v2 layout only when the entire role list agrees.
        if t["instruction"]=="buy_exact_quote_in_v2":
            if SCHEMA["instructions"]["buy_exact_quote_in_v2"]["accounts"]!=SCHEMA["instructions"]["buy_v2"]["accounts"]:entry["status"]="LAYOUT_NOT_EQUIVALENT";continue
            t=t|{"instruction":"buy_v2"}
        entry["template"]=t;k=t["roles"];extra=[m.FEE]
        if m.FEE in k.values():extra=[]
        keys=list(k.values())+extra
        if cached is not None:
            # Saved account bytes are a screening witness only, never a fresh simulation anchor.
            try:
                if "rawPreAccounts" not in cached:
                    entry["status"]="SAVED_PRECONDITION_UNAVAILABLE";entry["reason"]=cached.get("reason","prior account evidence unavailable");continue
                saved=context(t,cached["rawPreAccounts"],extra)
                entry["savedContextScreen"]="PASSED"
                entry["savedTokenChecks"]=saved[-1]
                if w["side"]=="sell" and int(saved[3]["amountRaw"])==0:
                    entry["status"]="SAVED_PRECONDITION_UNAVAILABLE";entry["reason"]="saved user base balance is zero";continue
            except (ValueError,KeyError,TypeError,AttributeError,OverflowError) as err:
                entry["status"]="SAVED_PRECONDITION_UNAVAILABLE";entry["reason"]=str(err);continue
        if not args.execute or stop:continue
        requests+=1;status,res=m.rpc(secret,keys,w["slot"],requests);entry["status"]=status
        if status in STOP:stop=status
        if status!="SUCCESS":continue
        entry["rawPreAccounts"]=res
        try:
            pre=context(t,res,extra);slot,by,ins,ub,uq,checks=pre
            pa=ins["accounts"];pf=pa["pool"]["fields"];buy=w["side"]=="buy";q=w["quoteMint"]
            entry["tokenChecks"]=checks
            b=int(pa["baseVault"]["amountRaw"]);raw=int(pa["quoteVault"]["amountRaw"]);supply=int(pa["baseMint"]["supplyRaw"])
            tiers=pa["feeConfig"]["fields"]["fee_tiers" if q==m.SOL else "stable_fee_tiers"]
            amount=min(10**pa["baseMint"]["decimals"],b//10000)
            if not buy:amount=min(amount,int(ub["amountRaw"]))
            pred=economics(b,raw,pf["virtual_quote_reserves"],supply,tiers,amount,buy,pf["coin_creator"])
            if pred is None:raise ValueError("amount unavailable")
            if buy and (pred["payment"]>int(uq["amountRaw"]) or pred["payment"]>(10_000_000 if q==m.SOL else 1_000_000)):raise ValueError("bounded quote budget unavailable")
            if not buy and (pred["gross"]>raw-pf["protocol_fees"]-pf["creator_fees"]):raise ValueError("conditional reserve cap")
            entry["prediction"]=pred;entry["preSlot"]=slot
            limit=pred["payment"] if buy else pred["payment"]
            encoded=wire(t,amount,limit)
        except (ValueError,KeyError,TypeError,AttributeError,OverflowError) as err:entry["status"]="PRECONDITION_UNAVAILABLE";entry["reason"]=str(err);continue
        entry["simulationAttempted"]=True
        requested=post_keys(t);entry["postAccountCount"]=len(requested)
        requests+=1;status,sim=simulate(secret,encoded,requested,slot,requests);entry["status"]=status
        if status in STOP:stop=status
        if status!="SUCCESS":
            if isinstance(sim,dict) and "rpcError" in sim:entry["rpcError"]=sim["rpcError"]
            # A single diagnostic-only attempt without post accounts can expose
            # the native rejection masked by RPC response-account limits.
            # It can NEVER qualify parity, even if execution succeeds.
            if status=="RPC_ERROR_-32602":
                requests+=1;ds,dr=simulate(secret,encoded,[],slot,requests)
                entry["diagnosticOnly"]={"status":ds}
                if ds in STOP:stop=ds
                if ds=="SUCCESS":
                    value=dr.get("value",{})
                    entry["diagnosticOnly"].update(error=value.get("err"),logs=(value.get("logs") or [])[-15:],slot=dr.get("context",{}).get("slot"))
                    entry["rawDiagnosticSimulation"]=dr
                elif isinstance(dr,dict) and "rpcError" in dr:entry["diagnosticOnly"]["rpcError"]=dr["rpcError"]
            continue
        entry["rawSimulation"]=sim;entry["verification"]=compare(t,pre,sim,pred);entry["status"]=entry["verification"]["status"]
    out={"phase":"RUST.4-FULL-B.3U","resumeReportSha256":a.digest(args.resume_report.read_bytes()) if args.resume_report else None,"selectionDiagnostics":selection_diagnostics,"selectionGroups":selection_groups,
         "candidateCount":len(rows),"simulationAttempts":sum(x.get("simulationAttempted",False) for x in results),
         "knownEconomicsExactCases":sum(x.get("verification",{}).get("knownEconomicsExact",False) for x in results),
         "auditStatus":"NO_ELIGIBLE_CANDIDATES" if not rows else "CANDIDATES_EVALUATED" if args.execute else "PLAN_ONLY",
         "feeReportSha256":a.digest(args.fee_report.read_bytes()),"projectionCursor":cursor,"checkpointHash":checkpoint,
         "manifestSha256":a.digest(a.h.stable(rows)),"counts":dict(collections.Counter(x["status"] for x in results)),"rpcRequests":requests,"rpcStopped":stop,
         "results":results,**dict.fromkeys(a.FLAGS,False),"limitations":["Post-simulation response restricted to ten required message accounts; a diagnostic-only fallback without returned accounts cannot qualify economic parity.",
           "Resume mode revalidates historical transaction templates and screens saved account states before any fresh RPC; saved state is never used for current execution parity.",
           "Buyback recipient verified as a configured wallet-owned canonical quote ATA, not a wallet address; observed buyback delta remains conditional.",
           "Direct v2 standard-base amounts only; unsigned simulation using observed public accounts; no signing or submission.",
           "Rust admitted opaque eight-byte suffix lengths are reproduced exactly; unknown fields remain uninterpreted. Such simulation cases can establish known-field parity only, not full layout qualification.",
           "Original empty-run cursor can be reused; projected row population may still include later backfills. Not an independent holdout.",
           "Same slot plus exact event prestate/config/mint checks required. No claim of full bank-state equivalence across slots.",
           "Pool accounting conditional on native-observed buyback amount. No independent buyback or all-in cost qualification.",
           "Canonical legacy USDC issuer authorities are separately reported; initialized account/extension checks do not eliminate issuer risk. Missing accounts, failed simulations and mismatches retained."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"results":[{k:v for k,v in x.items() if k not in ("rawTemplateTransaction","rawPreAccounts","rawSimulation","rawDiagnosticSimulation","witness","template")}|{"witness":{k:x["witness"][k] for k in ("pool","side","signature","slot")}} for x in results],"report":str(args.output)},indent=2))
    return 0 if rows else 2
if __name__=="__main__":raise SystemExit(main())
