#!/usr/bin/env python3
"""RUST.7CD-R1.3B.2: ordered cached lamport ledger and scoped fee-flow evidence."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
PARENT="fc88be4cf52ab9834efc1e87e6d1fd20880384f4"
PHASE="RUST.7CD-R1.3B.2"
spec=importlib.util.spec_from_file_location("accounting",HERE/"rust7cd-accounting.py")
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
q=a.q;h=a.h;n=a.n;r=a.r;rpc=a.rpc
WSOL=a.WSOL;LEGACY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
SYSTEM="11111111111111111111111111111111"
ATA="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
INIT={"initializeAccount","initializeAccount2","initializeAccount3"}
MOVE={"transfer","transferChecked"}
SYSTEM_ZERO={"allocate","allocateWithSeed","assign","assignWithSeed"}
TOKEN_ZERO={"initializeImmutableOwner","initializeAccount","initializeAccount2","initializeAccount3","syncNative",
            "getAccountDataSize","approve","approveChecked","revoke","setAuthority","initializeMint","initializeMint2",
            "mintTo","mintToChecked","burn","burnChecked","freezeAccount","thawAccount"}
def raw(v):
    if isinstance(v,bool) or not isinstance(v,(int,str)) or (isinstance(v,str) and not v.isdecimal()):raise ValueError("invalid raw amount")
    v=int(v)
    if not 0<=v<=2**64-1:raise ValueError("raw amount out of range")
    return v

def parsed(x):
    ix=x["ix"];p=ix.get("parsed")
    return (ix.get("programId"),p.get("type"),p.get("info",{})) if isinstance(p,dict) else (ix.get("programId"),None,{})

def position(x):return (x["outer"],x["index"])

def keys_for(tx):
    keys=[k.get("pubkey") if isinstance(k,dict) else k for k in tx["transaction"]["message"]["accountKeys"]]
    if not keys or len(set(keys))!=len(keys) or not all(isinstance(k,str) for k in keys):raise ValueError("invalid account keys")
    return keys

def mint_map(tx,seq,keys):
    # No transfer-amount matching. Use recorded balance/initialization/checked mint identity.
    evidence=collections.defaultdict(set);edges=[]
    for side in ("preTokenBalances","postTokenBalances"):
        for row in tx["meta"].get(side,[]):
            evidence[keys[row["accountIndex"]]].add(row["mint"])
    for x in seq:
        program,typ,i=parsed(x)
        if program not in n.TOKEN_PROGRAMS:continue
        if typ in INIT:evidence[i["account"]].add(i["mint"])
        if typ in MOVE or typ=="transferCheckedWithFee":
            src,dst=i.get("source"),i.get("destination")
            if isinstance(src,str) and isinstance(dst,str):
                edges.append((src,dst))
                if i.get("mint"):
                    evidence[src].add(i["mint"]);evidence[dst].add(i["mint"])
    # Propagate through unchecked SPL transfers only when identity is unambiguous.
    for _ in range(len(edges)+1):
        changed=False
        for src,dst in edges:
            v=evidence[src]|evidence[dst]
            if v!=evidence[src] or v!=evidence[dst]:
                evidence[src]=set(v);evidence[dst]=set(v);changed=True
        if not changed:break
    return {k:next(iter(v)) for k,v in evidence.items() if len(v)==1}, {k:sorted(v) for k,v in evidence.items() if len(v)>1}

def rent_witnesses(seq):
    # Legacy ATA creation: system creates the 165-byte token account at
    # rent exemption, followed by initialization. Use only scoped creation
    # evidence, not a guessed historical rent constant or the swap residual.
    witnesses=[]
    for j,x in enumerate(seq):
        program,typ,i=parsed(x)
        if program!=ATA or typ not in ("create","createIdempotent") or i.get("tokenProgram")!=LEGACY:continue
        account=i.get("account");height=x["height"]
        if not isinstance(height,int):continue
        children=[]
        for z in seq[j+1:]:
            if z["outer"]!=x["outer"] or not isinstance(z["height"],int) or z["height"]<=height:break
            children.append(z)
        creates=[];inits=[]
        for z in children:
            p,t,d=parsed(z)
            if p==SYSTEM and t=="createAccount" and d.get("newAccount")==account and d.get("owner")==LEGACY and d.get("space")==165:
                creates.append((z,d))
            if p==LEGACY and t in INIT and d.get("account")==account and d.get("mint")==i.get("mint") and d.get("owner")==i.get("wallet"):
                inits.append(z)
        if len(creates)==len(inits)==1 and position(creates[0][0])<position(inits[0]):
            witnesses.append({"account":account,"lamports":raw(creates[0][1]["lamports"]),"position":position(creates[0][0])})
    return witnesses

def ledger(tx):
    keys=keys_for(tx);meta=tx["meta"];seq=n.flatten(tx)
    if seq is None or len(meta["preBalances"])!=len(keys) or len(meta["postBalances"])!=len(keys):raise ValueError("missing ordered evidence")
    pre=dict(zip(keys,map(raw,meta["preBalances"])));post=dict(zip(keys,map(raw,meta["postBalances"])))
    bal=pre.copy();moves=[];unknown=[];issues=[];mints,conflicts=mint_map(tx,seq,keys)
    def move(src,dst,amount,kind,pos):
        amount=raw(amount)
        if src not in bal or (dst is not None and dst not in bal) or src==dst:
            issues.append({"position":pos,"reason":"INVALID_LAMPORT_ENDPOINT","source":src,"destination":dst});return
        if bal[src]<amount:
            issues.append({"position":pos,"reason":"NEGATIVE_BALANCE","source":src,"available":bal[src],"amount":amount})
        before=bal[src];bal[src]-=amount
        if dst is not None:bal[dst]+=amount
        moves.append({"position":pos,"kind":kind,"source":src,"destination":dst,"amount":amount,"sourceBefore":before})
    move(keys[0],None,meta["fee"],"TRANSACTION_FEE",(-1,-1))
    for x in seq:
        program,typ,i=parsed(x);pos=position(x)
        if program==SYSTEM:
            if typ in ("createAccount","createAccountWithSeed"):move(i["source"],i["newAccount"],i["lamports"],typ,pos)
            elif typ in ("transfer","transferWithSeed"):move(i["source"],i["destination"],i["lamports"],typ,pos)
            elif typ not in SYSTEM_ZERO:unknown.append({"position":pos,"program":program,"type":typ})
        elif program in n.TOKEN_PROGRAMS:
            if typ in MOVE or typ=="transferCheckedWithFee":
                src,dst=i.get("source"),i.get("destination")
                mint=mints.get(src)
                if mint is None or mint!=mints.get(dst):
                    unknown.append({"position":pos,"program":program,"type":typ,"reason":"MINT_UNVERIFIED"})
                elif mint==WSOL:
                    if program!=LEGACY or typ=="transferCheckedWithFee" or i.get("feeAmount") is not None:
                        unknown.append({"position":pos,"program":program,"type":typ,"reason":"UNSUPPORTED_NATIVE_TRANSFER"})
                    else:move(src,dst,i.get("amount",i.get("tokenAmount",{}).get("amount")),"WSOL_TRANSFER",pos)
            elif typ=="closeAccount":
                account=i["account"]
                if account not in bal or bal[account]<0:issues.append({"position":pos,"reason":"CLOSE_BALANCE_UNAVAILABLE","account":account})
                else:move(account,i["destination"],bal[account],"TOKEN_CLOSE_REFUND",pos)
            elif typ not in TOKEN_ZERO:unknown.append({"position":pos,"program":program,"type":typ})
    residuals={k:post[k]-bal[k] for k in keys if post[k]!=bal[k]}
    return {"moves":moves,"unknownSystemOrTokenOperations":unknown,"issues":issues,"mintConflicts":conflicts,
            "endpointResiduals":residuals,"endpointExact":not residuals,"knownOperationReplayExact":not residuals and not unknown and not issues and not conflicts,
            "accountCount":len(keys),"fee":raw(meta["fee"]),"rentWitnesses":rent_witnesses(seq),
            "limitation":"Parsed system/token movement replay; arbitrary program-owned lamport mutations may be invisible. Endpoint equality is not proof of every intermediate state."}

def lifecycle(tx,account,L,scoped_debit):
    keys=keys_for(tx);idx=keys.index(account);meta=tx["meta"];seq=n.flatten(tx)
    ops=a.operations(seq,account)
    rent_values={w["lamports"] for w in L["rentWitnesses"]}
    rent=next(iter(rent_values)) if len(rent_values)==1 else None
    by_pos=collections.defaultdict(list)
    for v in L["moves"]:
        if account in (v["source"],v["destination"]):by_pos[tuple(v["position"])].append(v)
    pre=raw(meta["preBalances"][idx]);post=raw(meta["postBalances"][idx])
    balance=pre;token=None;active=False;owner=None;issues=[];events=[];epochs=[];epoch=None
    related={account}
    for x in seq:
        pos=position(x);program,typ,i=parsed(x)
        before=balance
        for v in by_pos[pos]:
            if v["source"]==account:
                balance-=v["amount"]
                if v["destination"]:related.add(v["destination"])
            else:
                balance+=v["amount"];related.add(v["source"])
        relevant=account in i.values() or account in (x["ix"].get("accounts") or []) or pos in by_pos
        if not relevant:continue
        if program==LEGACY and typ in INIT and i.get("account")==account:
            if active or i.get("mint")!=WSOL:issues.append({"position":pos,"reason":"INVALID_INIT"})
            active=True;owner=i.get("owner")
            token=balance-rent if rent is not None else None
            if token is not None and token<0:issues.append({"position":pos,"reason":"INIT_BELOW_RENT"})
            epoch={"initPosition":pos,"owner":owner,"initialLamports":balance,"rentWitnessLamports":rent,"initialTokenAmount":token}
        elif program==LEGACY and typ=="syncNative" and i.get("account")==account:
            if not active:issues.append({"position":pos,"reason":"SYNC_BEFORE_INIT"})
            if rent is not None:
                nxt=balance-rent
                if nxt<0 or (token is not None and nxt<token):issues.append({"position":pos,"reason":"INVALID_SYNC"})
                token=nxt
        elif program==LEGACY and typ in MOVE and account in (i.get("source"),i.get("destination")):
            transfers=[v for v in by_pos[pos] if v["kind"]=="WSOL_TRANSFER"]
            if not active or len(transfers)!=1:issues.append({"position":pos,"reason":"TRANSFER_LIFECYCLE_UNVERIFIED"})
            elif token is not None:
                token+=transfers[0]["amount"]*(1 if transfers[0]["destination"]==account else -1)
                if token<0 or balance-rent<token:issues.append({"position":pos,"reason":"TOKEN_OVERDRAW_OR_UNSYNCED"})
        elif program==LEGACY and typ=="closeAccount" and i.get("account")==account:
            closes=[v for v in by_pos[pos] if v["kind"]=="TOKEN_CLOSE_REFUND"]
            if not active or epoch is None or len(closes)!=1 or i.get("owner")!=owner or balance!=0:
                issues.append({"position":pos,"reason":"CLOSE_LIFECYCLE_UNVERIFIED"})
            else:
                epoch.update({"closePosition":pos,"refundDestination":i.get("destination"),"refundLamports":closes[0]["amount"],
                              "rentRefundComponent":rent,"otherRefundLamports":closes[0]["amount"]-rent if rent is not None else None,
                              "lastSyncedTokenAmount":token})
                epochs.append(epoch)
            active=False;token=None;owner=None;epoch=None
        elif program in n.TOKEN_PROGRAMS and typ not in ("initializeImmutableOwner","getAccountDataSize"):
            if account in (i.get("account"),i.get("source"),i.get("destination")) or typ is None:
                issues.append({"position":pos,"reason":"UNSUPPORTED_TARGET_TOKEN_OPERATION","type":typ})
        if balance<0:issues.append({"position":pos,"reason":"NEGATIVE_LAMPORT_BALANCE"})
        if pos in by_pos or program in n.TOKEN_PROGRAMS and typ in INIT|{"syncNative","closeAccount"}:
            events.append({"position":pos,"type":typ,"lamportsBefore":before,"lamportsAfter":balance,"tokenAmount":token})
    residual={k:v for k,v in L["endpointResiduals"].items() if k in related}
    native_moves=[v for v in L["moves"] if v["kind"]=="WSOL_TRANSFER" and account in (v["source"],v["destination"])]
    transfer_debit=sum(v["amount"]*(1 if v["source"]==account else -1) for v in native_moves)
    checks={"emptyEndpoints":pre==post==0,"closedEveryEpoch":bool(epochs) and not active and epoch is None,
            "orderedLifecycle":not issues,"targetEndpoint":balance==post,"relatedEndpoints":not residual,
            "wholeTransactionKnownReplay":L["knownOperationReplayExact"],"rentWitnessAvailable":rent is not None,
            "mintAndTransferDebit":transfer_debit==int(n.transfers(seq,account)["nominalNetDebitRaw"])}
    return {"account":account,"checks":checks,"passed":all(checks.values()),"epochs":epochs,"events":events,"issues":issues,
            "relatedResiduals":residual,"wholeNativeTransferDebit":transfer_debit,"scopedSwapDebit":scoped_debit,
            "outsideSwapNativeTransferDebit":transfer_debit-scoped_debit,"rentWitnessLamports":rent,
            "refundsReconstructedNotIndividuallyObserved":True}

def fee_trace(w,tx):
    seq=n.flatten(tx);payload=n.CPI+bytes.fromhex(w["nativeEventPayload"])
    events=[x for x in seq if x["payload"]==payload]
    if len(events)!=1:return {"available":False}
    linked=n.scope(seq,events[0])
    if linked is None:return {"available":False}
    parent,children=linked;f=w["fields"];v,math=r.evaluate(w,r.calculate)
    mint={"SOL":WSOL,"USDC":a.USDC}.get(w["quoteSymbol"]);mints,_=mint_map(tx,seq,keys_for(tx))
    edges=[];unknown=[]
    for x in children:
        program,typ,i=parsed(x)
        if program not in n.TOKEN_PROGRAMS:continue
        if typ in MOVE:
            src,dst=i.get("source"),i.get("destination")
            if mints.get(src)==mints.get(dst)==mint:
                edges.append({"position":position(x),"source":src,"destination":dst,"amount":raw(i.get("amount",i.get("tokenAmount",{}).get("amount"))),
                              "authority":i.get("authority"),"program":program})
            elif not mints.get(src) or not mints.get(dst):unknown.append(position(x))
        elif typ=="transferCheckedWithFee" or typ is None:unknown.append(position(x))
    net=collections.Counter()
    for e in edges:net[e["destination"]]+=e["amount"];net[e["source"]]-=e["amount"]
    acc=parent["ix"].get("accounts") or []
    if v is None or len(acc)<9:return {"available":False}
    if parent["name"]=="multi_hop_swap":
        if len(acc)<26:return {"available":False}
        uq,pq=acc[1],acc[20]
    else:uq,pq=acc[6],acc[8]
    protocol_account=f.get("protocol_fee_recipient_token_account")
    return {"available":not unknown,"instruction":parent["name"],"quoteMint":mint,"gross":v["gross"],"payment":v["payment"],
            "fees":dict(zip(("lp","protocol","creator","cashback"),v["fees"])),"buyback":h.d.raw(f,"buyback_fee"),
            "userQuoteAccount":uq,"poolQuoteAccount":pq,"userNetCredit":net[uq],"poolNetCredit":net[pq],
            "otherQuoteAccountNetCredits":{k:value for k,value in sorted(net.items()) if k not in (uq,pq) and value},
            "reportedProtocolRecipientAccount":protocol_account,"protocolRecipientNetCredit":net[protocol_account] if protocol_account and protocol_account!=SYSTEM else None,
            "edges":edges,"unknownTransfers":unknown,"allRecipientRolesVerified":False,"spendableReserveVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--native-dir",type=Path,required=True);p.add_argument("--qualified",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    for filename in ("rust7cd-accounting.py","rust7cd-qualified-native.py"):
        if (HERE/filename).read_bytes()!=subprocess.check_output(["git","show",PARENT+":scripts/"+filename],cwd=HERE.parent):
            raise ValueError("frozen accounting helper changed")
    manifest=q.plan(args)
    if manifest!=h.read_json(args.native_dir/"manifest.json"):raise ValueError("manifest mismatch")
    counts=collections.Counter();results=[]
    for entry in manifest["selected"]:
        w=entry["witness"];role=entry["role"];cache=rpc.cache_read(args.native_dir/"transactions"/(w["signature"]+".json"),w["signature"],w["slot"])
        if cache is None:raise ValueError("missing cached witness")
        tx=cache["transaction"];counts[role+":total"]+=1
        try:
            L=ledger(tx);base=a.direct(w,tx) if role=="DIRECT" else a.multi(w,tx)
            T=fee_trace(w,tx);life=None
            counts[role+":lamportEndpointsExact"]+=int(L["endpointExact"])
            counts[role+":knownLamportReplayExact"]+=int(L["knownOperationReplayExact"])
            counts[role+":feeTraceAvailable"]+=int(T["available"])
            if role=="DIRECT":
                counts["DIRECT:scopedAndRoutingExact"]+=int(base.get("scopedPassed",False) and base.get("routingExact",False))
                account=base["accounts"]["userQuoteTransfers"]
                if account["status"]=="EPHEMERAL_WSOL_LIFECYCLE_OBSERVED":
                    counts["DIRECT:ephemeralTotal"]+=1
                    old=h.inspect(w,tx)["inspection"]["userQuoteTransfers"]
                    life=lifecycle(tx,old["account"],L,int(old["nominalNetDebitRaw"]))
                    counts["DIRECT:ephemeralLifecycleExact"]+=int(life["passed"])
                full=base["fullAccountReconciliation"] or (life is not None and life["passed"] and all(v["passed"] for k,v in base["accounts"].items() if k!="userQuoteTransfers"))
                counts["DIRECT:accountReconciliationCandidate"]+=int(full and base["scopedPassed"] and base["routingExact"] and base["allMintsVerified"])
            else:counts["MULTIHOP:localLegCandidatePassed"]+=int(base.get("localLegCandidatePassed",False))
            results.append({"role":role,"signature":w["signature"],"kind":w["kind"],"ledger":L,"lifecycle":life,"feeTrace":T})
        except (KeyError,TypeError,ValueError,IndexError) as e:
            results.append({"role":role,"signature":w["signature"],"kind":w["kind"],"error":type(e).__name__,"detail":str(e)})
            counts[role+":unavailable"]+=1
    result={"phase":PHASE,"membershipSha256":manifest["membershipSha256"],"qualifiedSha256":manifest["qualifiedSha256"],
            "auditSha256":h.digest(Path(__file__).read_bytes()),"counts":dict(counts),
            "nativeDirectVerified":False,"nativeMultiHopVerified":False,"holdoutVerified":False,"feeScheduleVerified":False,"executionReady":False,"coverageComplete":False,
            "results":results,"limitations":["Ordered known-operation reconstruction, not an execution trace of arbitrary program-owned lamport writes.",
            "Rent comes from scoped ATA creation witnesses only; no default constant or residual-fitting. Missing rent stays unresolved.",
            "Fee destination traces do not independently prove every recipient role or accrued liabilities. Multi-hop end-to-end economics remain unverified."]}
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,result)
    pending=[]
    for x in results:
        if "error" in x:pending.append({k:v for k,v in x.items() if k!="ledger"});continue
        L=x["ledger"];life=x["lifecycle"]
        if not L["knownOperationReplayExact"] or life and not life["passed"]:
            pending.append({"signature":x["signature"],"role":x["role"],"residualCount":len(L["endpointResiduals"]),
                "residualExamples":dict(list(L["endpointResiduals"].items())[:4]),"unknown":L["unknownSystemOrTokenOperations"][:8],
                "ledgerIssues":L["issues"][:4],"lifecycleFailedChecks":[k for k,v in life["checks"].items() if not v] if life else [],
                "lifecycleIssues":life["issues"][:4] if life else []})
    print(json.dumps({k:v for k,v in result.items() if k!="results"}|{"report":str(args.output),"pending":pending},indent=2))
    return 0 if not counts["DIRECT:unavailable"] and not counts["MULTIHOP:unavailable"] else 1

if __name__=="__main__":raise SystemExit(main())
