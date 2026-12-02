"""Native historical account identity, independent of address convention."""
def token_identity(tx,address,mint,owner,program):
    keys=tx.get("transaction",{}).get("message",{}).get("accountKeys")
    if not isinstance(keys,list) or not all(isinstance(k,dict) for k in keys):return False
    idx=[i for i,k in enumerate(keys) if k.get("pubkey")==address]
    if len(idx)!=1 or not keys[idx[0]].get("writable"):return False
    if program not in ("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"):return False
    for name in ("preTokenBalances","postTokenBalances"):
        balances=tx.get("meta",{}).get(name)
        if not isinstance(balances,list):return False
        rows=[r for r in balances if r.get("accountIndex")==idx[0]]
        if len(rows)!=1:return False
        r=rows[0]
        if (r.get("mint"),r.get("owner"),r.get("programId"))!=(mint,owner,program):return False
        amount=r.get("uiTokenAmount",{}).get("amount")
        if not isinstance(amount,str) or not amount.isascii() or not amount.isdecimal() or len(amount)>20 or int(amount)>=2**64:return False
    return True
