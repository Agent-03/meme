#!/usr/bin/env python3
"""Native sweep attribution: exact payload in successful invocation or CPI parent.
Do not infer roles from bucket amounts or counter deltas."""
import argparse
import base64
import collections
import hashlib
import importlib.util
import json
import re
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("counter",HERE/"rust7i-counter-audit.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
h=m.h;n=h.native
SOURCE="d8031b66a726f0cfe3d99422afac8f5dd4265ab474de8abdbdb846f66b27876c"
IX={bytes.fromhex("20f6bf3408c949ba"):"CREATOR",bytes.fromhex("0830be07b644b7e5"):"PROTOCOL"}
LOG={"SweepCreatorFee":"CREATOR","SweepProtocolFee":"PROTOCOL"}
DISC=bytes.fromhex("82a42461e48287a5")
INVOKE=re.compile(r"Program ([1-9A-HJ-NP-Za-km-z]{1,44}) invoke \[([0-9]+)\]")
END=re.compile(r"Program ([1-9A-HJ-NP-Za-km-z]{1,44}) (success|failed(?::.*)?)")

def log_scopes(logs):
    """Preserve multiplicity; no attribution from a sibling or failed ancestor."""
    if not isinstance(logs,list):return None
    stack=[];out=[]
    for line in logs:
        if not isinstance(line,str) or "log truncated" in line.lower():return None
        match=INVOKE.fullmatch(line)
        if match:
            program,depth=match.groups()
            if int(depth)!=len(stack)+1 or len(stack)>=64:return None
            stack.append({"program":program,"labels":[],"payloads":[],"children":[]})
            continue
        match=END.fullmatch(line)
        if match:
            program,status=match.groups()
            if not stack or stack[-1]["program"]!=program or status!="success":return None
            f=stack.pop();local=f["children"]
            if f["program"]==n.AMM:
                role=LOG.get(f["labels"][0]) if len(f["labels"])==1 else None
                local.extend((p,role) for p in f["payloads"])
            if stack:stack[-1]["children"].extend(local)
            else:out.extend(local)
            continue
        if not stack or stack[-1]["program"]!=n.AMM:continue
        if line.startswith("Program log: Instruction: "):stack[-1]["labels"].append(line[len("Program log: Instruction: "):])
        elif line.startswith("Program data: "):
            try:b=base64.b64decode(line[len("Program data: "):],validate=True)
            except ValueError:return None
            if b.startswith(DISC):stack[-1]["payloads"].append(b.hex())
    return out if not stack else None

def cpi_scopes(tx):
    seq=n.flatten(tx)
    if seq is None:return []
    out=[]
    for i,e in enumerate(seq):
        b=e["payload"]
        if not b.startswith(n.CPI+DISC):continue
        row={"payload":b[len(n.CPI):].hex(),"role":None,"transferExact":False}
        out.append(row)
        height=e["height"]
        if type(height)!=int or height<2:continue
        parent=None
        for j in range(i-1,-1,-1):
            x=seq[j]
            if x["outer"]!=e["outer"] or type(x["height"])!=int:break
            if x["height"]<height:
                if x["height"]==height-1 and x["payload"] in IX:parent=j
                break
        if parent is None:continue
        p=seq[parent];acc=p["ix"].get("accounts")
        if not isinstance(acc,list) or len(acc)!=12 or acc[11]!=n.AMM:continue
        row.update(role=IX[p["payload"]],accounts=acc,parentPosition=[p["outer"],p["index"]],eventPosition=[e["outer"],e["index"]])
        end=parent+1
        while end<len(seq) and seq[end]["outer"]==p["outer"]:
            hh=seq[end]["height"]
            if type(hh)!=int:break
            if hh<=p["height"]:break
            end+=1
        if end<len(seq) and seq[end]["outer"]==p["outer"] and type(seq[end]["height"])!=int:continue
        if not parent<i<end:continue
        children=seq[parent+1:end]
        row["vaultTransfers"]=n.transfers(children,acc[5])
        row["recipientTransfers"]=n.transfers(children,acc[7])
        row["directTransferPrograms"]=[x["ix"].get("programId") for x in children if x["height"]==height and x["ix"].get("programId") in n.TOKEN_PROGRAMS]
    return out

def validate_cpi(row,event,vaults):
    f=event["fields"];acc=row.get("accounts")
    if not acc or [acc[0],acc[2],acc[3],acc[6]]!=[f["payer"],f["pool"],f["quote_mint"],f["recipient"]]:return False,False,False
    # Event roles are independently named by discriminator; vault identity corroborated where retained.
    expected=vaults.get((f["pool"],f["quote_mint"],f["base_mint"]))
    bound=expected is not None and acc[5] in expected
    a=row.get("vaultTransfers");b=row.get("recipientTransfers");amount=m.u64(f["amount"])
    if a is None or b is None:return True,bound,False
    def exact(t,credit):
        if t["unparsedTouchingInstructions"] or len(t["transfers"])!=1:return False
        x=t["transfers"][0]
        return (x["source"]==acc[5] and x["destination"]==acc[7] and x["type"] in ("transfer","transferChecked")
                and x["feeEvidence"] is None and m.u64(x["amountRaw"])==amount
                and int(t["creditRaw"])==(amount if credit else 0) and int(t["debitRaw"])==(0 if credit else amount))
    return True,bound,amount>0 and acc[4] in n.TOKEN_PROGRAMS and row["directTransferPrograms"]==[acc[4]] and exact(a,False) and exact(b,True)

def read_raw(path,db):
    by=collections.defaultdict(list);ids=set();last=m.AFTER;summary=None;digest=hashlib.sha256()
    with path.open("rb") as f:
        for line in f:
            digest.update(line)
            if len(line)>32*1024*1024 or summary is not None:raise ValueError("invalid raw stream")
            z=json.loads(line)
            if z["type"]=="SUMMARY":summary=z;continue
            rid=z["receiptId"]
            if z["type"]!="RAW_RECEIPT" or not last<rid<=m.THROUGH:raise ValueError("raw receipt ordering")
            last=rid;ids.add(rid)
            if hashlib.sha256(z["raw"].encode()).hexdigest()!=z["receiptHash"] or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("raw receipt hash mismatch")
            raw=json.loads(z["raw"])
            tx=raw.get("rawTransaction");sig=raw.get("signature")
            if sig is None and isinstance(tx,dict):sig=tx.get("transaction",{}).get("signatures",[None])[0]
            if sig!=z["signature"]:raise ValueError("signature provenance mismatch")
            by[sig].append((z,raw))
    if summary is None or summary.get("phase")!="RUST.7I.1C.2" or summary.get("checkpointHash")!=m.HASH or summary.get("receiptsScanned")!=500000 or summary.get("afterExclusive")!=m.AFTER or summary.get("throughInclusive")!=m.THROUGH:raise ValueError("wrong raw summary")
    return by,ids,digest.hexdigest()

def receipt_evidence(z,raw,slot):
    if m.slot_number(z["slot"])!=slot:return None,[]
    if raw.get("type")=="program_log":
        if raw.get("observedSuccess") is not True or "err" not in raw or raw["err"] is not None or raw.get("logRetention")!="FULL" or m.slot_number(raw.get("slot"))!=slot:return None,[]
        return log_scopes(raw.get("logs")),[]
    tx=raw.get("rawTransaction")
    if not isinstance(tx,dict) or m.slot_number(tx.get("slot"))!=slot or tx.get("transaction",{}).get("signatures",[None])[0]!=z["signature"] or tx.get("meta",{}).get("err",1) is not None:return None,[]
    logs=log_scopes(tx["meta"].get("logMessages"))
    return logs,cpi_scopes(tx)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--witness",type=Path,required=True);p.add_argument("--raw",type=Path,required=True);p.add_argument("--counter",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    prior=h.read_json(a.counter)
    if prior.get("sourceSha256")!=SOURCE or prior.get("inventoryPassed") is not True:raise ValueError("wrong counter report")
    with h.readonly(a.directory) as db:
        pools,receipts,_,digest=m.read_witness(a.witness,db)
        if digest!=SOURCE:raise ValueError("wrong frozen witness")
        events,blocked,dedup=m.deduplicate(receipts)
        sweeps=[e for e in events if e["name"]=="SweepPoolFeeEvent"]
        if len(sweeps)!=1640:raise ValueError("wrong sweep population")
        by,ids,raw_digest=read_raw(a.raw,db)
        if not {z["receiptId"] for z in receipts}<=ids:raise ValueError("missing raw target receipts")
        vaults=collections.defaultdict(set)
        for z in pools:
            s,status=m.snapshot(z,db)
            if status!="MATCHED":raise ValueError("vault regression")
            w=z["witness"];vaults[(s["pool"],s["quote"],s["mint"])].add(w["quoteVault"])
    grouped=collections.defaultdict(list)
    for e in sweeps:grouped[e["signature"]].append(e)
    counts=collections.Counter();matrix=collections.Counter();details=[]
    for sig,ee in grouped.items():
        expected=collections.Counter(e["payload"] for e in ee)
        logs=[];cpis=[];contradictions=[]
        for z,raw in by[sig]:
            ls,cs=receipt_evidence(z,raw,ee[0]["slot"])
            if ls is not None:
                if collections.Counter(p for p,r in ls)!=expected:contradictions.append(z["receiptId"])
                else:logs.append((z["receiptId"],ls))
            if cs:
                if collections.Counter(x["payload"] for x in cs)!=expected:contradictions.append(z["receiptId"])
                else:cpis.append((z["receiptId"],cs))
        for e in ee:
            payload=e["payload"];roles=set();log_ids=[];cpi_ids=[];transfers=[];bound=False
            for rid,ls in logs:
                rs=[r for p,r in ls if p==payload]
                if rs and None not in rs and len(set(rs))==1:roles.add(rs[0]);log_ids.append(rid)
            for rid,cs in cpis:
                matches=[c for c in cs if c["payload"]==payload]
                valid=[(c,validate_cpi(c,e,vaults)) for c in matches]
                rs={c["role"] for c,v in valid if v[0]}
                if len(rs)==1 and all(v[0] for c,v in valid):
                    roles.update(rs);cpi_ids.append(rid);bound|=all(v[1] for c,v in valid)
                    if all(v[2] for c,v in valid):transfers.append(rid)
            role=next(iter(roles)) if len(roles)==1 and not contradictions else None
            status="CONFLICT_OR_INCOMPLETE_RECEIPT" if contradictions or len(roles)>1 else "CPI_ATTRIBUTED" if role and cpi_ids else "LOG_ATTRIBUTED" if role else "UNRESOLVED"
            counts[status]+=1
            if role:matrix[(e["fields"]["bucket"],role)]+=1
            counts["scopedTransferExact"]+=int(role is not None and bool(transfers))
            counts["scopedTransferAndVaultIdentity"]+=int(role is not None and bool(transfers) and bound)
            details.append({"event":e,"role":role,"status":status,"logReceiptIds":log_ids,"cpiReceiptIds":cpi_ids,
                            "transferReceiptIds":transfers,"vaultIdentityCorroborated":bound,"contradictoryReceiptIds":contradictions})
    isolated=[]
    for x in prior["intervals"]:
        p,c=x["previous"],x["current"];e=x["sweep"]
        match=[v for v in details if v["event"]["signature"]==e["signature"] and v["event"]["payload"]==e["payload"]]
        isolated.append({"signature":e["signature"],"pool":p["pool"],"bucket":e["fields"]["bucket"],"amount":e["fields"]["amount"],
                         "offsetBefore":p["offset"],"offsetAfter":c["offset"],"offsetDelta":c["offset"]-p["offset"],
                         "effectiveQuoteDelta":c["rawQuote"]+c["offset"]-p["rawQuote"]-p["offset"],
                         "comparison":x["comparison"],"instructionRoles":[v["role"] for v in match]})
    out={"phase":"RUST.7I.1C.2","witnessSha256":digest,"rawSha256":raw_digest,"counterSha256":h.digest(a.counter.read_bytes()),
         "sweepOccurrences":len(sweeps),"counts":dict(counts),"observedBucketRoles":[{"bucket":k[0],"role":k[1],"occurrences":v} for k,v in sorted(matrix.items())],
         "isolatedSweepOffsetEvidence":isolated,"results":details,"bucketRoleVerified":False,"feeLiabilitiesVerified":False,
         "spendableQuoteVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,"rpcRequests":0,
         "limitations":["Scoped instruction logs identify observed instruction roles, not deployed executable semantics. CPI discriminator and account binding are separate evidence.",
                        "Full transaction transfer checks are nominal scoped token movements; no whole-transaction or Token-2022 spendability claim.",
                        "Repeated identical event payloads are attributed only when all occurrences agree. Incomplete or contradictory complete receipt multisets excluded.",
                        "Bucket mapping remains candidate pending independent qualification. No inferred reserve adjustment."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,out)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"report":str(a.output)},indent=2))
if __name__=="__main__":main()
