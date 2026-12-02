#!/usr/bin/env python3
"""Offline C16 closeout: report evidenced behavior separately from original gates.
No qualification threshold change, RPC, database write, or simulation."""
import argparse
import hashlib
import json
from pathlib import Path
from collections import Counter

def read(path):
    raw=path.read_bytes()
    return json.loads(raw),hashlib.sha256(raw).hexdigest()

def require(ok,message):
    if not ok:raise ValueError(message)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    root=args.source
    require(not args.output.exists() and not args.output.resolve().is_relative_to(Path("/srv/meme-radar/data").resolve()),"new research output required")
    paths={"reserve":"reserve/report.json","amm":"resume-20261202-175740/amm/report.json","boundary":"c13-20261202-181125/report.json","lp":"c14-20261202-182028/lp/report.json","curve":"c15-20261202-182557/report.json"}
    reports={};hashes={}
    for key,path in paths.items():
        reports[key],hashes[key]=read(root/path)
    reserve,amm,boundary,lp,curve=(reports[k] for k in paths)
    require(hashes["reserve"]=="8971404b1a6bfd3a77d047d27386372d446cc0c1a109f836662f4fc57d753556","wrong C10 reserve report")
    require(boundary["reserveReportSha256"]==lp["reserveReportSha256"]==hashes["reserve"],"reserve provenance mismatch")
    require(boundary["phase"]=="RUST.4-FULL-C.13" and lp["phase"]=="RUST.4-FULL-C.14-LP" and curve["phase"]=="RUST.4-FULL-C.4R-C15","wrong closeout phases")
    for key,folder in (("amm","resume-20261202-175740/amm"),("curve","c15-20261202-182557")):
        manifest,sha=read(root/folder/"manifest.json")
        require(reports[key]["manifestSha256"]==sha,"manifest digest mismatch "+key)
        require([x["witness"] for x in reports[key]["results"]]==manifest["candidates"],"candidate membership mismatch "+key)
    cases=[(entry,z) for entry in amm["results"] for z in entry["cases"]]
    positive=sum(z.get("knownScopeExact") is True for _,z in cases)
    missing=[(entry,z) for entry,z in cases if z.get("knownScopeExact") is not True]
    require(len(cases)==8 and positive==7 and len(missing)==1,"unexpected AMM population")
    entry,case=missing[0]
    require(case.get("reason")=="conditional amount unavailable" and case["sizeTokens"]==1,"wrong AMM boundary candidate")
    econ=boundary["historicalZeroPayment"]
    def zero(e):
        return e["gross"]==3 and e["fees"]==[1,1,1] and e["payment"]==0 and e["amount"]==1000000
    require(zero(econ),"historical zero boundary not reproduced")
    attempts=boundary["boundaryAttempts"]
    exact=[z for z in attempts if z.get("nativeRejectionExact") is True and z.get("preSlot")==z.get("simulationSlot") and zero(z["economics"]) and z.get("error")=={"InstructionError":[1,{"Custom":6004}]}]
    amm_behavior=boundary["nativeBoundaryRejectionExact"] is True and bool(exact)
    lp_rows=lp["lpRows"]
    lp_counts=Counter(x["event"] for x in lp_rows if x["status"]=="KNOWN_FLOW_EXACT")
    accounts=Counter(z["status"] for x in lp_rows for z in x.get("accounts",{}).values())
    lp_known=len(lp_rows)==22 and lp_counts=={"WithdrawEvent":20,"DepositEvent":2} and accounts=={"EXACT":87,"EXACT_LIFECYCLE":23} and all(x.get("poolSideKnownFlowsExact") is True and x.get("lpMintPdaBound") is True and all(x["nativeVaultIdentity"].values()) for x in lp_rows)
    curve_cases=[z for x in curve["results"] for z in x["cases"]]
    curve_good=[x for x in curve["results"] if len(x["cases"])==2 and {z["size"] for z in x["cases"]}=={1,100} and all(z.get("knownScopeExact") is True for z in x["cases"])]
    original={"ammPositiveOnly":amm["independentAmmKnownScopePassed"],"curveOriginal":curve["independentCurveSimulationPassed"],"curveCombined":curve["combinedCurveSimulationPassed"],"curveSeparateCoverage":curve["separateSupportedCoveragePassed"],"lpFullLayout":reserve["checks"]["bothSupportedLpFlows"],"reserveFull":reserve["prospectiveReserveGatePassed"]}
    out={"phase":"RUST.4-C16-OFFLINE-SUPPORTED-EVIDENCE","sourceReports":paths,"sourceSha256":hashes,
         "supportedEvidence":{"ammPositiveCases":positive,"ammExpectedRejectionVerified":amm_behavior,"ammEightOutcomesExplained":amm_behavior,
             "lpKnownFlowsExact":lp_known,"lpExactEvents":dict(lp_counts),"lpAccountStatuses":dict(accounts),
             "curveFullyQualifiedCases":sum(z.get("knownScopeExact") is True for z in curve_cases),"curveFullyQualifiedDistinctMints":len(curve_good),
             "curveSupportedQuoteCounts":dict(Counter(x["witness"]["quoteMint"] for x in curve_good))},
         "originalQualificationFlags":original,"originalFlagsModified":False,"category4GreenSupportedResearchScope":False,
         "executionReady":False,"coverageComplete":False,"rpcRequests":0,
         "limitations":["Original acceptance remains incomplete; this is an evidence inventory, not a new passing gate.",
             "AMM rejection is a separately verified outcome; not an eighth positive round trip.",
             "LP 264-byte documented prefix and observed zero suffix retained separately. Full suffix semantics and independent pool supply/counter evidence unresolved.",
             "Fourth supported USDC curve still missing. No new sample requested.",
             "No general claim that unsupported variants are safe or that live execution is qualified."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps(out,indent=2))
if __name__=="__main__":main()
