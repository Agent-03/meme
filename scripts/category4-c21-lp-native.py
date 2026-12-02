#!/usr/bin/env python3
"""C21: deployed LP quote counter formula and observed zero-fee settlements.
No RPC, collection, signing, decoder admission change, or rewrite of prior reports."""
import argparse
import hashlib
import json
import struct
from pathlib import Path
from collections import Counter

ELF_SHA="c75b6c042e6111965915ebafaba02fd4b241ff508326f6d7c83873910bba1722"
ACCOUNT_SHA="92d73e652befd8495a83af09958f333ceff7507ec102c7e6beef1edf47efa6d1"
RESERVE_SHA="8971404b1a6bfd3a77d047d27386372d446cc0c1a109f836662f4fc57d753556"
AMM="pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
LEGACY="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
QUOTES={"So11111111111111111111111111111111111111112","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"}
TOKEN22="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
WINDOWS={
"counter_sum":(0x6dc40,0x6dca8,"313fa4e4d938a57637eec254b88e130c5255275a2c64ba87c7788e0b89a97fa3"),
"quote_less_counters":(0x6dea8,0x6e038,"d29671069e198ea480977c01bab475177afc47bdb25e9837b60f427a6beea097"),
"deposit_counter_call":(0x313c8,0x31420,"e5e92a5771d88c6fe138d2665a0fea4058447d24c856fc42ef50f1762b4f21ff"),
"withdraw_counter_call":(0x340e0,0x34140,"812ab15b085df5435888dcba17996e563e864d6b3bc525f58114313e27530220"),
"deposit_serializer":(0xa6340,0xa66e0,"affe7fb7c2fe9721b65ad97a3ce8ff373406e559ba2e49f2bdb3189b7f2dfce3"),
"withdraw_serializer":(0xa6710,0xa6ab0,"08bdbe607489a8e222cb75e18d3f230f8889b3d85cae293f84ca80533afaec47"),
"deposit_quote_inverse":(0x31d40,0x31df8,"bc2aae5ce9eec475de3edc86003c80b20e5d226e34a9cd63e5ee4fe583aa09f8"),
"deposit_quote_transfer":(0x32078,0x32140,"47db86d1f3b7485b89148967841dccbf17d2a83d7af7c03ac2352b8c85b789fe"),
"deposit_event_assembly":(0x327c8,0x32a68,"f5fe120e68c2c18ef75c6da54ebfa697956351fd1c1bca97f34c4ee611d4a2cd"),
"withdraw_quote_net":(0x34a38,0x34af8,"a27593107ec415c69d24391f498c28b9435a0a8ce4b858777439de90d218949b"),
"withdraw_quote_transfer":(0x34d60,0x34e08,"42a4d15dc864e9d6fc395b7b3db25a0722480727e77bd06246d570acd2b18553"),
"withdraw_event_assembly":(0x35428,0x356c8,"a8d4a5f8c3a40ecbbbfc41dd7fa0361c8e5795365ef4b5fe749dc56da9fc486b"),
"fee_net_helper":(0x76ad8,0x76d58,"e15985194615d8b8f40001e1e02c10f078dbb8dc8b1a6e31ac4c15a6cf6f13f9"),
"fee_inverse_helper":(0x76d58,0x77008,"08689076dbb1d071ed87085fafd55365b6d3ed33521f0a9354ca4a99c2449823"),
"fee_ceil_cap":(0xf2698,0xf2808,"7e974ec865f0abd6f3e4bc4e51ef4b35cf32f6414ac16babda21b037c8acaf25"),
"fee_source_path":(0x11ca8f,0x11caba,"d6ff7221653bb11ddc1311dfcf59b10f5fca90a3f2dc458cff6e268569dfa5ed")}
def digest(raw):return hashlib.sha256(raw).hexdigest()
def read(path):
    raw=path.read_bytes();return json.loads(raw),digest(raw)
def require(ok,msg):
    if not ok:raise ValueError(msg)
def verify_elf(elf):
    require(digest(elf)==ELF_SHA,"unexpected deployed executable")
    require(elf[:4]==b"\x7fELF" and struct.unpack_from("<H",elf,18)[0]==0x107,"not expected SBF ELF")
    for name,(lo,hi,sha) in WINDOWS.items():require(digest(elf[lo:hi])==sha,"trace mismatch: "+name)
    # The whole executable and the analyzed instruction windows are pinned.
    return {k:{"start":hex(lo),"endExclusive":hex(hi),"sha256":sha} for k,(lo,hi,sha) in WINDOWS.items()}
def decode(name,payload,schema):
    entry=schema[name];raw=bytes.fromhex(payload)
    require(len(raw)==264 and raw[:8]==bytes(entry["discriminator"]),"LP payload discriminator/length")
    i=8;fields={}
    for key,kind in entry["fields"]:
        if kind=="pubkey":fields[key]=raw[i:i+32].hex();i+=32
        else:fields[key]=int.from_bytes(raw[i:i+8],"little",signed=kind=="i64");i+=8
    require(i==256,"unexpected pinned prefix length")
    return fields,int.from_bytes(raw[i:i+8],"little")
def counter_range(reserve,supply,lp,amount,withdraw):
    # Floor for withdrawal and ceil for deposit. Exact integer inverse,
    # not a measurement of the actual historical counter balance.
    require(supply>0 and lp>0 and reserve>=0 and amount>=0,"LP bounds")
    if withdraw:
        low=(amount*supply+lp-1)//lp
        high=((amount+1)*supply-1)//lp
    else:
        low=((amount-1)*supply)//lp+1
        high=amount*supply//lp
    low=max(0,low);high=min(reserve,high)
    return [reserve-high,reserve-low] if low<=high else None
def check_quote(row,acc,ev,amount,withdraw):
    accounts=row["accounts"];user,vault=accounts[acc[7]],accounts[acc[10]]
    program=vault.get("tokenProgram")
    if program not in (LEGACY,TOKEN22) or user.get("tokenProgram")!=program or user.get("mint")!=acc[4] or vault.get("mint")!=acc[4]:return False
    if user.get("owner")!=acc[2] or vault.get("owner")!=acc[0]:return False
    # In this retained population the pool quote ledger has exactly one
    # transfer operation. Match user operation by native instruction position.
    if vault["status"]!="EXACT" or vault.get("residual")!=0:return False
    ops=vault["operations"]
    if len(ops)!=1 or ops[0]["type"] not in ("transfer","transferChecked"):return False
    v=ops[0];sign=-1 if withdraw else 1
    if v["delta"]!=sign*amount or vault["observedDelta"]!=sign*amount:return False
    if v["outer"]!=ev["parentPosition"][0]:return False
    position=[v["outer"],v["inner"]]
    if user["status"]=="EXACT":
        matches=[o for o in user["operations"] if [o["outer"],o["inner"]]==position]
        return user.get("residual")==0 and len(matches)==1 and matches[0]["type"]==v["type"] and matches[0]["delta"]==-sign*amount
    if user["status"]=="EXACT_LIFECYCLE":
        ops=user["operations"]
        for i,o in enumerate(ops):
            if o.get("position")==position and o["type"]==v["type"] and i>0:
                return o["tokenAfter"]-ops[i-1]["tokenAfter"]==-sign*amount
    return False
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True)
    p.add_argument("--lp",type=Path,required=True)
    p.add_argument("--probe",type=Path,required=True)
    p.add_argument("--elf",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True)
    args=p.parse_args()
    require(not args.output.exists() and not args.output.resolve().is_relative_to(Path("/srv/meme-radar/data").resolve()),"new research output required")
    schema=json.loads((Path(__file__).resolve().parent.parent/"rust/decoder/lp-research-schema.json").read_text())
    traces=verify_elf(args.elf.read_bytes())
    probe,probe_sha=read(args.probe);reserve,reserve_sha=read(args.source/"reserve/report.json");lp,lp_sha=read(args.lp)
    require(reserve_sha==RESERVE_SHA and lp["reserveReportSha256"]==RESERVE_SHA and probe["reserveSha256"]==RESERVE_SHA,"reserve source mismatch")
    require(lp["phase"]=="RUST.4-FULL-C.14-LP" and probe["phase"]=="RUST.4-C17-ONCHAIN-IDL" and probe["program"]==AMM,"wrong evidence phases")
    prior,prior_sha=read(args.prior)
    require(prior["phase"]=="RUST.4-FULL-C.20-LP-BINARY-EVIDENCE" and prior["sourceHashes"]=={"reserve":reserve_sha,"lp":lp_sha,"probe":probe_sha,"executable":ELF_SHA},"C20 provenance mismatch")
    deployed=probe["programData"]
    require(deployed["executableSha256"]==ELF_SHA and deployed["accountSha256"]==ACCOUNT_SHA and deployed["deploymentSlot"]==471854493,"unexpected deployment identity")
    by={}
    for entry in lp["lpRows"]:
        key=(entry["signature"],entry["event"],entry["pool"])
        require(key not in by,"ambiguous LP occurrence")
        by[key]=entry
    out=[];seen=set()
    for tx in reserve["nativeRecovery"]["settlements"]:
        for ev in tx["settlement"]["events"]:
            name=ev.get("event")
            if name not in schema:continue
            acc=ev["accounts"];key=(tx["signature"],name,acc[0])
            require(key not in seen and key in by,"LP occurrence missing/duplicate");seen.add(key)
            row=by[key];fields,fee=decode(name,ev["payload"],schema)
            require(len(acc)==15 and acc[14]==AMM and tx["slot"]>=deployed["deploymentSlot"],"LP deployment or parent mismatch")
            require(all(ev["fields"][k]==v for k,v in fields.items() if not isinstance(v,str)),"LP numeric prefix mismatch")
            require(ev.get("opaqueTailHex")==row.get("opaqueTail")==fee.to_bytes(8,"little").hex(),"suffix evidence mismatch")
            require(row["status"]=="KNOWN_FLOW_EXACT" and row["poolSideKnownFlowsExact"] is True and row["lpMintPdaBound"] is True and all(row["nativeVaultIdentity"].values()),"C14 native LP evidence not exact")
            require(tx["settlement"]["archivePayloadMultiplicityExact"] is True and all(ev.get(k) is True for k in ("argumentsAndRoleExact","lpInstructionExact","scopedTransfersExact")),"LP scoped native evidence mismatch")
            withdraw=name=="WithdrawEvent";suffix="out" if withdraw else "in"
            amount=fields["quote_amount_"+suffix];base=fields["base_amount_"+suffix]
            lp_amount=fields["lp_token_amount_in" if withdraw else "lp_token_amount_out"]
            supply=fields["lp_mint_supply"];q=acc[4]
            accounts=row["accounts"]
            require(len(accounts)==5 and all(x["status"] in ("EXACT","EXACT_LIFECYCLE") for x in accounts.values()),"native ledger incomplete")
            # Historical zero-fee settlement proof, not future mint policy.
            # Arbitrary quote mints are valid for raw native LP accounting,
            # not for canonical SOL/USDC trade quote qualification.
            quote_exact=check_quote(row,acc,ev,amount,withdraw)
            exact=quote_exact and fee==0
            counter_bounds=counter_range(fields["pool_quote_token_reserves"],supply,lp_amount,amount,withdraw)
            # Independent native transfers and balances already checked in C14.
            # This is an additional reported-reserve proportionality diagnostic,
            # not an independent historical mint/account supply observation.
            def proportional(reserve_value):
                v=lp_amount*reserve_value
                return v//supply if withdraw else (v+supply-1)//supply
            proportionality={"base":proportional(fields["pool_base_token_reserves"])==base,"quote":proportional(fields["pool_quote_token_reserves"])==amount} if supply else {"base":False,"quote":False}
            out.append({"signature":tx["signature"],"slot":tx["slot"],"event":name,"pool":acc[0],"quoteMint":q,"quoteTransferFeeRaw":fee,
                "nativeZeroFeeExact":exact,"knownFlowsExact":True,"quoteProgram":accounts[acc[10]].get("tokenProgram"),"canonicalTradeQuote":q in QUOTES,"inferredCombinedCounterRange":counter_bounds,"fullSupportedLayoutExact":exact,"lpSupplyReported":supply,"lpMintBurnAmount":lp_amount,
                "reportedSupplyProportionality":proportionality,"eventPosition":ev["eventPosition"]})
    require(len(out)==22 and seen==set(by),"LP cohort mismatch")
    counts=Counter(x["event"] for x in out if x["fullSupportedLayoutExact"])
    all_exact=counts=={"DepositEvent":2,"WithdrawEvent":20}
    prior_checks=reserve["checks"]
    other_checks=all(v is True for k,v in prior_checks.items() if k!="bothSupportedLpFlows")
    result={"phase":"RUST.4-FULL-C.21-LP-NATIVE-SETTLEMENT","priorReportSha256":prior_sha,"sourceHashes":{"reserve":reserve_sha,"lp":lp_sha,"probe":probe_sha,"executable":ELF_SHA},"deployment":deployed,
         "traceWindows":traces,"field":{"researchName":"quote_transfer_fee","type":"u64","offset":256,"eventBytes":264,"officialNameKnown":False,
          "deposit":"gross quote transfer minus required net quote amount","withdraw":"gross quote transfer minus expected net received"},
         "fullSupportedLayoutCounts":dict(counts),"nativeZeroFeeCountsByProgram":dict(Counter(x["quoteProgram"] for x in out if x["nativeZeroFeeExact"])),"counterFormulaCompatibleCount":sum(x["inferredCombinedCounterRange"] is not None for x in out),"positiveCounterRequiredCount":sum(x["inferredCombinedCounterRange"] is not None and x["inferredCombinedCounterRange"][0]>0 for x in out),"baseProportionalityExactCount":sum(x["reportedSupplyProportionality"]["base"] for x in out),"all22SupportedLpEventsExact":all_exact,"reportedSupplyProportionalityCounts":dict(Counter("EXACT" if all(x["reportedSupplyProportionality"].values()) else "DIFFERENT" for x in out)),
         "originalReserveChecks":prior_checks,"otherReserveChecksPassed":other_checks,"separateSupportedLpLayoutAndReserveEvidencePassed":all_exact and other_checks and all(x["inferredCombinedCounterRange"] is not None and x["reportedSupplyProportionality"]["base"] for x in out),
         "historicalPoolSupplyIndependentlyAnchored":False,"originalQualificationChanged":False,"executionReady":False,"coverageComplete":False,"rpcRequests":0,"rows":out,
         "limitations":["Binary data-flow evidence for this exact deployment; historical slots are after deployment. No historical program replay attestation.",
             "Local research field name, not an official IDL name. Nonzero transfer-fee variants remain unqualified.",
             "Binary computes spendable quote as raw quote less two stored counters; inferred combined counter ranges are compatibility diagnostics, not independent historical state measurements.",
             "Raw LP settlement coverage is distinct from SOL/USDC trade pricing eligibility. Zero observed fees do not certify future Token-2022 configuration or extensions.",
             "Original reserve holdout remains immutable. This is supplemental evidence, not production decoder admission."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(result,f,indent=2)
    print(json.dumps({k:v for k,v in result.items() if k not in ("rows","traceWindows")}|{"report":str(args.output)},indent=2))
    return 0 if result["separateSupportedLpLayoutAndReserveEvidencePassed"] else 1
if __name__=="__main__":raise SystemExit(main())
