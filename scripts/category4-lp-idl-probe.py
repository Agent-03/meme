#!/usr/bin/env python3
"""Read-only C17: check both canonical on-chain IDL locations for LP layout.
No signing, subscription, archive mutation, or qualification override.
"""
import argparse
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import zlib
HERE=Path(__file__).resolve().parent
PMP="ProgM6JCCvbYkfKqJYHePx4xxSUSqJp7rh8Lyv7nk7S"
SEED=b"idl".ljust(16,b"\0")
LIMIT=8*1024*1024
PIN=json.loads((HERE.parent/"rust/decoder/lp-research-schema.json").read_text())
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
def sha(b):return hashlib.sha256(b).hexdigest()
def inflate(data,mode):
    z=zlib.decompressobj(mode)
    out=z.decompress(data,LIMIT+1)
    if len(out)>LIMIT or z.unconsumed_tail or z.unused_data or not z.eof:raise ValueError("invalid or oversized compressed IDL")
    return out
def decode_legacy(b):
    if len(b)<44 or b[:8] not in [hashlib.sha256((n+":IdlAccount").encode()).digest()[:8] for n in ("internal","account")]:raise ValueError("legacy IDL discriminator")
    size=int.from_bytes(b[40:44],"little")
    if not 0<size<=len(b)-44:raise ValueError("legacy IDL bounds")
    return inflate(b[44:44+size],zlib.MAX_WBITS)
def decode_pmp(b,program,base58_decode):
    # Canonical Metadata layout from generated official client, 96 byte header.
    if len(b)<96 or b[0]!=2 or b[1:33]!=program or b[65] not in (0,1) or b[66]!=1 or b[67:83]!=SEED:raise ValueError("canonical metadata identity")
    encoding,compression,fmt,source=b[83:87]
    size=int.from_bytes(b[87:91],"little")
    if not 0<size<=len(b)-96:raise ValueError("metadata bounds")
    if source!=0:raise ValueError("external metadata reference; not followed automatically")
    if fmt not in (0,1):raise ValueError("non-JSON metadata format")
    data=b[96:96+size]
    if encoding==2:data=base58_decode(data.decode("ascii"))
    elif encoding==3:data=base64.b64decode(data,validate=True)
    elif encoding not in (0,1):raise ValueError("metadata encoding")
    if compression==1:data=inflate(data,16+zlib.MAX_WBITS)
    elif compression==2:data=inflate(data,zlib.MAX_WBITS)
    elif compression!=0:raise ValueError("metadata compression")
    if len(data)>LIMIT:raise ValueError("metadata size cap")
    return data
def normalized(name):
    return re.sub(r"(?<!^)(?=[A-Z])","_",name).lower()
def fields(idl,name):
    types=idl.get("types",[]);events=idl.get("events",[])
    if not isinstance(types,list) or not isinstance(events,list):return None
    matches=[x for x in types if x.get("name")==name and x.get("type",{}).get("kind")=="struct"]
    legacy=[x for x in events if x.get("name")==name and "fields" in x]
    if len(matches)==1:rows=matches[0]["type"]["fields"]
    elif len(legacy)==1:rows=legacy[0]["fields"]
    else:return None
    if not isinstance(rows,list):return None
    return [[normalized(x["name"]),"pubkey" if x["type"]=="publicKey" else x["type"]] for x in rows]
def examine(idl,events):
    out={}
    sizes={"u8":1,"i8":1,"bool":1,"u16":2,"i16":2,"u32":4,"i32":4,"u64":8,"i64":8,"u128":16,"i128":16,"pubkey":32}
    for name,pinned in PIN.items():
        old=pinned["fields"];new=fields(idl,name);observed=[x for x in events if x["event"]==name]
        old_len=8+sum(sizes[t] for _,t in old)
        observed_lengths=sorted({len(bytes.fromhex(x["payload"])) for x in observed})
        row={"pinnedFields":len(old),"pinnedBytesIncludingDiscriminator":old_len,"observedLengths":observed_lengths,"observedEvents":len(observed),"status":"SCHEMA_UNAVAILABLE"}
        if new is not None:
            row["fields"]=new;row["prefixExact"]=new[:len(old)]==old
            row["additionalFields"]=new[len(old):] if row["prefixExact"] else None
            length=8+sum(sizes[t] for _,t in new) if all(isinstance(t,str) and t in sizes for _,t in new) else None
            row["candidateBytesIncludingDiscriminator"]=length
            row["status"]="LENGTH_AND_PREFIX_MATCH_CANDIDATE" if row["prefixExact"] and bool(observed) and observed_lengths==[length] else "SCHEMA_DOES_NOT_EXPLAIN_OBSERVED_LAYOUT"
            if row["status"]=="LENGTH_AND_PREFIX_MATCH_CANDIDATE":
                row["additionalRawHex"]=sorted({x["payload"][old_len*2:] for x in observed})
        out[name]=row
    return out
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--source",type=Path,required=True);p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(Path("/srv/meme-radar/data").resolve()):p.error("new research output required")
    e=load("independent","category4-independent-economics-v2.py");m=e.m;n=e.n
    rp=args.source/"reserve/report.json";raw=rp.read_bytes()
    if sha(raw)!="8971404b1a6bfd3a77d047d27386372d446cc0c1a109f836662f4fc57d753556":raise ValueError("wrong reserve source")
    reserve=json.loads(raw);events=[z for x in reserve["nativeRecovery"]["settlements"] for z in x["settlement"]["events"] if z.get("event") in PIN]
    if len(events)!=22:raise ValueError("wrong LP witness population")
    program=m.AMM;pk=n.decode(program)
    legacy=m.b58(hashlib.sha256(n.decode(m.pda(program))+b"anchor:idl"+pk).digest())
    pmp=m.pda(PMP,pk,SEED)
    keys=[legacy,pmp,program]
    minimum=max(x["slot"] for x in reserve["nativeRecovery"]["settlements"])
    secret=e.a.rpc.rpc.env_key(args.env)
    status,response=m.rpc(secret,keys,minimum,1);requests=1
    out={"phase":"RUST.4-C17-ONCHAIN-IDL","program":program,"reserveSha256":sha(raw),"addresses":dict(zip(("legacy","canonicalPmp","program"),keys)),
         "captureStatus":status,"rawCapture":response,"sources":{},"fullHistoricalLayoutVerified":False,"executionReady":False}
    if status=="SUCCESS":
        slot=response["context"]["slot"];values=response["value"]
        if type(slot)!=int or slot<minimum or len(values)!=3:raise ValueError("invalid IDL capture")
        out["captureSlot"]=slot
        for name,account,owner in (("legacy",values[0],program),("canonicalPmp",values[1],PMP)):
            row={"status":"ACCOUNT_ABSENT"};out["sources"][name]=row
            if account is None:continue
            try:
                b=m.raw_account(account,owner)
                if account.get("executable") is not False:raise ValueError("metadata executable flag")
                row["accountSha256"]=sha(b)
                data=decode_legacy(b) if name=="legacy" else decode_pmp(b,pk,n.decode)
                idl=json.loads(data)
                if not isinstance(idl,dict):raise ValueError("not an IDL object")
                declared=idl.get("address",idl.get("metadata",{}).get("address"))
                if declared is not None and declared!=program:raise ValueError("IDL program address mismatch")
                row.update(status="DECODED",idlSha256=sha(data),idl=idl,events=examine(idl,events))
            except (ValueError,TypeError,KeyError,IndexError,AttributeError,zlib.error) as err:
                row.update(status="UNAVAILABLE_OR_UNSUPPORTED",reason=str(err))
        try:
            address=m.program(values[2])["programDataAddress"]
            if not address:raise ValueError("program data address missing")
            requests+=1
            st,pd=e.rpc(secret,"getAccountInfo",[address,{"encoding":"base64","commitment":"confirmed","minContextSlot":slot}],requests)
            out["programDataStatus"]=st
            if st=="SUCCESS":
                out["programData"]=e.program_data(pd,slot)|{"address":address}
                out["rawProgramData"]=pd
        except (ValueError,TypeError,KeyError,IndexError,AttributeError) as err:out["programDataError"]=str(err)
    out["rpcRequests"]=requests
    out["limitations"]=["Latest metadata can lag deployed code. Matching lengths are candidate schema evidence, not historical deployment attestation.","No inference from zero tails. Existing reports, LP economics and qualification gates unchanged.","Canonical inline JSON and legacy Anchor are inspected; external references/Codama schema forms may require separate review."]
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k not in ("rawCapture","rawProgramData","sources")}|{"sources":{k:{kk:vv for kk,vv in v.items() if kk!="idl"} for k,v in out["sources"].items()},"report":str(args.output)},indent=2))
if __name__=="__main__":main()
