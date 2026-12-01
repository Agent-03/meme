#!/usr/bin/env python3
"""Focused analysis of existing RUST.7H-R witnesses. No replay, RPC, or DB mutation."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
spec=importlib.util.spec_from_file_location("h",Path(__file__).with_name("rust7h-audit.py"))
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
def pool_detail(f):
    mint=f.get("base_mint");q=f.get("quote_mint");address=f.get("pool")
    try:expected=h.pool(mint,q)
    except (ValueError,TypeError,KeyError):expected=None
    try:
        actual=h.pda(h.AMM,b"pool",int(f["index"]).to_bytes(2,"little"),h.decode(f["creator"]),h.decode(mint),h.decode(h.SOL if q==h.ZERO else q))
    except (ValueError,TypeError,KeyError,OverflowError):actual=None
    sym=h.symbol(q)
    reasons=[]
    if expected is None:reasons.append("PDA_INPUT_INVALID")
    elif expected!=address:reasons.append("NONCANONICAL_POOL_PDA")
    if sym is None:reasons.append("UNSUPPORTED_QUOTE")
    if f.get("base_mint_decimals")!=6:reasons.append("UNSUPPORTED_BASE_DECIMALS")
    if sym and f.get("quote_mint_decimals")!=(9 if sym=="SOL" else 6):reasons.append("QUOTE_DECIMALS_MISMATCH")
    return {"mint":mint,"quoteMint":q,"pool":address,"canonicalPool":expected,"reportedCreator":f.get("creator"),
        "index":f.get("index"),"baseDecimals":f.get("base_mint_decimals"),"quoteDecimals":f.get("quote_mint_decimals"),
        "eventCreatorAndIndexPda":actual,"reportedPoolMatchesEventPda":actual is not None and actual==address,
        "reasons":reasons,"initialBaseRaw":f.get("pool_base_amount"),"initialQuoteRaw":f.get("pool_quote_amount")}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--diagnostic",type=Path,required=True);a=p.parse_args()
    inv=json.loads((a.diagnostic/"inventory.json").read_text())
    reasons=collections.Counter();pool_examples=[];migrations=[];grouped=collections.defaultdict(list)
    for w in inv["examples"]:
        if w["bucket"][0]=="CreatePoolEvent":
            d=pool_detail(w["fields"]);reasons.update(d["reasons"]);pool_examples.append({"source":"canonicalInventoryExample","state":w["bucket"][1],**d})
    with (a.diagnostic/"replay.jsonl").open() as f:
        for line in f:
            r=json.loads(line)
            if r["type"]!="MIGRATION_SOURCE":continue
            for e in r["decoded"]:
                if e["name"] not in ("CompletePumpAmmMigrationEvent","CreatePoolEvent"):continue
                k=(r["signature"],r["slot"])
                grouped[k].append((r,e))
                if e["name"]=="CreatePoolEvent":
                    d=pool_detail(e["fields"]);reasons.update(d["reasons"]);pool_examples.append({"source":"archiveReplayExample","receiptId":r["receiptId"],"flags":r["decoderFlags"],**d})
                else:
                    f=e["fields"];q=f.get("quote_mint");mint=f.get("mint")
                    try:expected=h.pool(mint,q);curve=h.curve(mint)
                    except (TypeError,ValueError,KeyError):expected=curve=None
                    migrations.append({"receiptId":r["receiptId"],"signature":r["signature"],"slot":r["slot"],"sourceKind":r["sourceKind"],
                       "flags":r["decoderFlags"],"markers":r["markers"],"mint":mint,"quoteMint":q,"pool":f.get("pool"),
                       "expectedPool":expected,"canonicalPoolMatches":expected is not None and expected==f.get("pool"),
                       "curveMatches":curve is not None and curve==f.get("bonding_curve"),"fields":f,"payload":e["payload"]})
    pairs=[]
    for (sig,slot),z in grouped.items():
        for r,e in z:
            if e["name"]!="CompletePumpAmmMigrationEvent":continue
            f=e["fields"]
            for rr,ee in z:
                if ee["name"]!="CreatePoolEvent":continue
                pf=ee["fields"]
                if f.get("mint")==pf.get("base_mint") and f.get("pool")==pf.get("pool"):
                    pairs.append({"signature":sig,"slot":slot,"migrationReceipt":r["receiptId"],"poolReceipt":rr["receiptId"],
                      "sameReceipt":r["receiptId"]==rr["receiptId"],"migrationFlags":r["decoderFlags"],"poolFlags":rr["decoderFlags"],
                      "quoteMatches":h.symbol(f.get("quote_mint"))==h.symbol(pf.get("quote_mint")) and h.symbol(f.get("quote_mint")) is not None,
                      "poolValidation":pool_detail(pf),"migrationBaseRaw":f.get("mint_amount"),"migrationLegacySolRaw":f.get("sol_amount")})
    out={"phase":"RUST.7H-R2-EXACT-WITNESSES","migrationExamples":migrations,"matchingTransactionPoolExamples":pairs,
         "poolExampleReasonCounts":dict(reasons),"poolExamples":pool_examples,
         "limitations":["Examples retained by prior diagnostic, not population counts. Matching decoded witnesses do not override receipt admission rules."]}
    print(json.dumps(out,indent=2))
if __name__=="__main__":main()
