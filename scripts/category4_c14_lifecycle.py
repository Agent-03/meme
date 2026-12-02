"""Ordered historical token-account identity and bounded lifecycle reconciliation."""
from category4_c13_accounts import token_identity
SYSTEM="11111111111111111111111111111111"
LEGACY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN22="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
PROGRAMS={LEGACY,TOKEN22}
WSOL="So11111111111111111111111111111111111111112"
INIT={"initializeAccount","initializeAccount2","initializeAccount3"}
def parsed(x):
    ix=x["ix"];p=ix.get("parsed")
    return (ix.get("programId"),p.get("type"),p.get("info",{})) if isinstance(p,dict) else (ix.get("programId"),None,{})
def pos(x):return (x["outer"],x["index"])
def raw(v):
    if isinstance(v,bool) or not isinstance(v,(int,str)) or isinstance(v,str) and (not v.isascii() or not v.isdecimal() or len(v)>20):raise ValueError("invalid raw integer")
    v=int(v)
    if not 0<=v<2**64:raise ValueError("raw bounds")
    return v
def endpoint(tx,key):
    keys=tx["transaction"]["message"]["accountKeys"]
    indices=[i for i,k in enumerate(keys) if k.get("pubkey")==key]
    if len(indices)!=1 or not keys[indices[0]].get("writable"):raise ValueError("account identity")
    i=indices[0];meta=tx["meta"]
    out=[]
    for side in ("pre","post"):
        rows=[r for r in meta[side+"TokenBalances"] if r["accountIndex"]==i]
        if len(rows)>1:raise ValueError("duplicate balance record")
        r=rows[0] if rows else None
        out.append((raw(meta[side+"Balances"][i]),None if r is None else (r["mint"],r.get("owner"),r.get("programId"),raw(r["uiTokenAmount"]["amount"]))))
    return out
def historical_user_identity(tx,seq,key,mint,owner,program,before):
    if token_identity(tx,key,mint,owner,program):return True
    if seq is None or program not in PROGRAMS:return False
    try:
        pre,post=endpoint(tx,key)
        if pre!=(0,None) or post[0]<=0 or post[1] is None or post[1][:3]!=(mint,owner,program):return False
        creates=[];inits=[]
        for x in seq:
            p,k,d=parsed(x)
            if p==SYSTEM and k in ("createAccount","createAccountWithSeed") and d.get("newAccount")==key:
                if d.get("owner")!=program or raw(d.get("lamports"))<=0:return False
                creates.append(pos(x))
            if p in PROGRAMS and k in INIT and d.get("account")==key:
                if (d.get("mint"),d.get("owner"),p)!=(mint,owner,program):return False
                inits.append(pos(x))
            if p in PROGRAMS and (key in d.values() or key in (x["ix"].get("accounts") or [])):
                if k in ("closeAccount","setAuthority") or k is None:return False
        return len(creates)==len(inits)==1 and creates[0]<inits[0]<before
    except (ValueError,TypeError,KeyError,IndexError,AttributeError):return False

def lifecycle(tx,seq,key,mint,owner,lamport_ledger=None):
    """Replay explicit token operations and account creation/closure.
    WSOL needs independent rent witness and complete known lamport replay.
    Missing balance is NOT automatically zero."""
    try:
        pre,post=endpoint(tx,key)
        ids={v[1][:3] for v in (pre,post) if v[1] is not None}
        for x in seq:
            p,k,d=parsed(x)
            if p in PROGRAMS and k in INIT and d.get("account")==key:ids.add((d.get("mint"),d.get("owner"),p))
        if len(ids)!=1:raise ValueError("ambiguous account epochs")
        identity=next(iter(ids));program=identity[2]
        if identity[:2]!=(mint,owner) or program not in PROGRAMS:raise ValueError("mint/owner/program mismatch")
        if any(v[1] is None and v[0]!=0 for v in (pre,post)):raise ValueError("missing token balance with nonzero lamports")
        active=pre[1] is not None;amount=pre[1][3] if active else 0;ops=[];creates=closes=0;allocated=False
        native=mint==WSOL
        rent=None;lamports=pre[0];moves={}
        if native:
            if program!=LEGACY or not lamport_ledger or not lamport_ledger.get("knownOperationReplayExact"):raise ValueError("WSOL lamport ledger unavailable")
            rents={w["lamports"] for w in lamport_ledger["rentWitnesses"]}
            if len(rents)!=1:raise ValueError("WSOL independent rent witness unavailable")
            rent=next(iter(rents))
            for v in lamport_ledger["moves"]:
                change=int(v["destination"]==key)-int(v["source"]==key)
                if change:moves[tuple(v["position"])]=moves.get(tuple(v["position"]),0)+change*v["amount"]
            if active and lamports<rent+amount:raise ValueError("WSOL pre-balance inconsistent")
        for x in seq:
            p,k,d=parsed(x);position=pos(x)
            if native:lamports+=moves.get(position,0)
            if p==SYSTEM and k in ("createAccount","createAccountWithSeed") and d.get("newAccount")==key:
                if active or allocated or d.get("owner")!=program or raw(d.get("lamports"))<=0:raise ValueError("invalid account creation")
                allocated=True
            if p not in PROGRAMS:continue
            if key not in d.values() and key not in (x["ix"].get("accounts") or []):continue
            if p!=program:raise ValueError("token program changed")
            if k=="initializeImmutableOwner":
                if active:raise ValueError("immutable owner after initialization")
                continue
            if k in INIT and d.get("account")==key:
                if active or not allocated or (d.get("mint"),d.get("owner"))!=(mint,owner):raise ValueError("initialization without matching creation")
                active=True;allocated=False;creates+=1;amount=lamports-rent if native else 0
            elif k=="syncNative" and d.get("account")==key:
                if not active or not native or lamports-rent<amount:raise ValueError("invalid sync")
                amount=lamports-rent
            elif k=="closeAccount" and d.get("account")==key:
                if not active or d.get("owner",d.get("authority"))!=owner or (not native and amount!=0) or (native and lamports!=0):raise ValueError("invalid close")
                active=False;amount=0;closes+=1
            elif k in ("transfer","transferChecked") and d.get("feeAmount") is None:
                if not active or d.get("mint",mint)!=mint:raise ValueError("transfer identity")
                sign=int(d.get("destination")==key)-int(d.get("source")==key)
                if not sign:raise ValueError("unsupported transfer role")
                amount+=sign*raw(d.get("amount",d.get("tokenAmount",{}).get("amount")))
            elif k in ("mintTo","mintToChecked","burn","burnChecked") and d.get("account")==key and d.get("mint")==mint and not native:
                if not active:raise ValueError("mint/burn inactive")
                amount+=(1 if k.startswith("mint") else -1)*raw(d.get("amount",d.get("tokenAmount",{}).get("amount")))
            else:raise ValueError("unsupported token operation: "+str(k))
            if not 0<=amount<2**64 or native and active and lamports<rent+amount:raise ValueError("account balance bounds")
            ops.append({"type":k,"position":position,"tokenAfter":amount})
        if active!=(post[1] is not None) or amount!=(post[1][3] if post[1] is not None else 0) or allocated:raise ValueError("final token endpoint differs")
        if pre[1] is None and not creates or post[1] is None and not closes:raise ValueError("missing lifecycle witness")
        if native and lamports!=post[0]:raise ValueError("WSOL lamport endpoint differs")
        return {"status":"EXACT_LIFECYCLE","mint":mint,"owner":owner,"tokenProgram":program,"createdEpochs":creates,"closedEpochs":closes,"rentWitness":rent,"operations":ops}
    except (ValueError,TypeError,KeyError,IndexError,AttributeError) as err:
        return {"status":"LIFECYCLE_UNRESOLVED","reason":str(err)}
