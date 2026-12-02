#!/usr/bin/env python3
"""Offline evidence consolidation. Original strict gates are never rewritten."""
import argparse
import hashlib
import importlib.util
import json
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

HERE=Path(__file__).resolve().parent
SOL="So11111111111111111111111111111111111111112"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def require(ok,reason):
    if not ok:raise ValueError(reason)
def load_module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True)
    p.add_argument("--original-final",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    require(not args.output.exists() and not args.output.resolve().is_relative_to(Path("/srv/meme-radar/data").resolve()),"new research output required")
    root=args.source
    paths={
      "final":args.original_final/"final-summary.json",
      "sustained":root/"sustained.json",
      "liveMigration":root/"live-migration.json",
      "offline":root/"closeout-20261202-175147/offline/report.json",
      "historicalMigration":root/"closeout-20261202-175147/offline/historical-migration.json",
      "network":root/"closeout-20261202-175147/network.json",
      "reserve":root/"reserve/report.json",
      "reservePlan":root/"reserve/plan.json",
      "ammOriginal":root/"amm/report.json",
      "amm":root/"resume-20261202-175740/amm/report.json",
      "boundary":root/"c13-20261202-181125/report.json",
      "lp":root/"c14-20261202-182028/lp/report.json",
      "probe":root/"c17-20261202-184511/lp-idl.json",
      "curveOriginal":root/"curve/report.json",
      "curveResume":root/"c18-20261202-185929/report.json",
      "curve":root/"c19-20261202-190601/report.json",
      "lpBinary":root/"c20-20261202-191418/report.json",
      "lpNative":root/"c21-20261202-191830/report.json"}
    reports={};hashes={}
    for key,path in paths.items():
        raw=path.read_bytes()
        reports[key]=json.loads(raw);hashes[key]=hashlib.sha256(raw).hexdigest()
    f=reports["final"];reserve=reports["reserve"];plan=reports["reservePlan"]
    amm=reports["amm"];boundary=reports["boundary"];curve=reports["curve"];lp=reports["lp"];native=reports["lpNative"];off=reports["offline"]
    require(hashes["final"]=="f06ad8aba7b4a35399a97978fec3008eb228ca1726c8d98efa61263f0be712cc","original final source mismatch")
    require(hashes["reserve"]=="8971404b1a6bfd3a77d047d27386372d446cc0c1a109f836662f4fc57d753556","original reserve mismatch")
    require(all(x["reserveReportSha256"]==hashes["reserve"] for x in (boundary,lp)) and off["sourceReserveSha256"]==hashes["reserve"],"reserve report linkage")
    require(native["priorReportSha256"]==hashes["lpBinary"] and native["sourceHashes"]==reports["lpBinary"]["sourceHashes"]=={"reserve":hashes["reserve"],"lp":hashes["lp"],"probe":hashes["probe"],"executable":"c75b6c042e6111965915ebafaba02fd4b241ff508326f6d7c83873910bba1722"},"LP evidence linkage")
    require(native["phase"]=="RUST.4-FULL-C.21-LP-NATIVE-SETTLEMENT" and curve["phase"]=="RUST.4-FULL-C.4R-C19" and amm["phase"]=="RUST.4-FULL-C.3R-C12","wrong phases")
    for key in ("ammOriginal","curveOriginal","amm","curveResume","curve"):
        mp=paths[key].with_name("manifest.json")
        manifest=json.loads(mp.read_text())
        require(reports[key]["manifestSha256"]==digest(mp),"manifest hash mismatch: "+key)
        require([x["witness"] for x in reports[key]["results"]]==manifest["candidates"],"candidate population mismatch: "+key)
        require(manifest["planSha256"]==hashes["reservePlan"],"frozen plan mismatch: "+key)
    require(amm["originalReportSha256"]==hashes["ammOriginal"] and curve["originalReportSha256"]==hashes["curveOriginal"] and curve["priorReportSha256"]==hashes["curveResume"],"native report lineage")
    q=load_module("qual",""+str(HERE/"category4-prospective-v3.py"))
    support=load_module("freeze",HERE/"category4_c11_support.py")
    frozen=support.fingerprint(q,SimpleNamespace(binary=HERE.parent/"target/release/meme-fee-holdout",native_binary=HERE.parent/"target/release/meme-category4-evidence"))==plan["frozenArtifacts"]==reserve["plan"]["frozenArtifacts"]
    original=f["checks"]
    expected_failed={"historicalMigration","liveMigration","independentCurveSimulation","independentAmmSimulation","networkFeeAndTipComponents","prospectiveReserveQualification"}
    require(len(original)==20 and {k for k,v in original.items() if v is not True}==expected_failed,"unexpected original qualification population")
    def migration(r):
        return r["phase"]=="RUST.7H-AUDIT" and r["passed"] is True and r["parityPassed"] is True and r["tokensCompared"]==r["tokensRequested"]==24 and bool(r["coverageChecks"]) and all(v is True for v in r["coverageChecks"].values()) and not r["mismatchCounts"]
    positive=[z for e in amm["results"] for z in e["cases"] if z.get("knownScopeExact") is True]
    missing=[z for e in amm["results"] for z in e["cases"] if z.get("knownScopeExact") is not True]
    require(len(amm["results"])==4 and len(positive)==7 and len(missing)==1 and missing[0]["sizeTokens"]==1 and missing[0].get("reason")=="conditional amount unavailable","AMM expected population")
    def zero(e):return e["gross"]==3 and e["fees"]==[1,1,1] and e["payment"]==0 and e["amount"]==1000000
    rejections=[z for z in boundary["boundaryAttempts"] if z.get("nativeRejectionExact") is True and z.get("preSlot")==z.get("simulationSlot") and z.get("error")=={"InstructionError":[1,{"Custom":6004}]} and zero(z["economics"]) and z.get("rawSimulation",{}).get("value",{}).get("err")==z["error"]]
    amm_ok=zero(boundary["historicalZeroPayment"]) and boundary["nativeBoundaryRejectionExact"] is True and bool(rejections) and all(bool(z["checks"]) and all(v is True for v in z["checks"].values()) for z in positive)
    good=[e for e in curve["results"] if len(e["cases"])==2 and {z["size"] for z in e["cases"]}=={1,100} and all(z.get("knownScopeExact") is True and z.get("status")=="MATCHED_CURVE_AND_LEDGER" and z["preSlot"]==z["rawSimulation"]["context"]["slot"]==z["rawNegativeSimulation"]["context"]["slot"] and z["rawNegativeSimulation"]["value"]["err"]["InstructionError"][1]=={"Custom":6002} for z in e["cases"])]
    curve_ok=curve["separateSupportedCoveragePassed"] is True and len({x["witness"]["mint"] for x in good})==4 and Counter(x["witness"]["quoteMint"] for x in good)=={SOL:2,USDC:2} and curve["knownScopeExactCases"]==8
    network=reports["network"];network_ok=network["priorityFeeAndTipQualificationPassed"] is True and len(network["cases"])==3 and all(z.get("nativeLamportLedgerExact") is True and z.get("feeScheduleExact") is True for z in network["cases"])
    lp_counts=Counter(x["event"] for x in native["rows"] if x["fullSupportedLayoutExact"] is True and x["nativeZeroFeeExact"] is True and x["inferredCombinedCounterRange"] is not None and x["reportedSupplyProportionality"]["base"] is True)
    lp_accounts=Counter(a["status"] for row in lp["lpRows"] for a in row["accounts"].values())
    reserve_ok=native["separateSupportedLpLayoutAndReserveEvidencePassed"] is True and lp_counts=={"DepositEvent":2,"WithdrawEvent":20} and len(native["rows"])==22 and lp_accounts=={"EXACT":87,"EXACT_LIFECYCLE":23} and len(reserve["checks"])==14 and all(v is True for k,v in reserve["checks"].items() if k!="bothSupportedLpFlows")
    sustained=reports["sustained"]
    recovery=off["historicalRecovery"]
    supplemental={"historicalMigration":migration(reports["historicalMigration"]),"liveMigration":migration(reports["liveMigration"]),"independentCurveSimulation":curve_ok,"independentAmmSimulation":amm_ok,"networkFeeAndTipComponents":network_ok,"prospectiveReserveQualification":reserve_ok}
    consolidated=original|supplemental
    extra={"frozenSourceAndBinariesUnchanged":frozen,"c10SustainedArchiveMemory":all(sustained[k] is True for k in ("arch8Passed","mem5mPassed","sustainedHardeningGatePassed","archiveOperationalGatePassed")),"fourMissingSwapsRecovered":len(recovery)==4 and len({(x["signature"],x["slot"]) for x in recovery})==3 and all(type(x["nativeReceipt"]) is int and x["pendingRecovery"] is None and len(x["matches"])==1 and x["matches"][0]["state"]=="TRADE" and x["matches"][0]["receipt"]==x["nativeReceipt"] for x in recovery) and len({x["matches"][0]["eventKey"] for x in recovery})==4}
    # Original positive-only AMM/curve/reserve flags never promoted.
    # Supplemental outcome/layout evidence has a different qualification
    # population, and inferred LP counter state is not independently anchored.
    supported=all(v is True for v in consolidated.values()) and all(v is True for v in extra.values())
    strict_lp=native["historicalPoolSupplyIndependentlyAnchored"] is True
    result={"phase":"RUST.4-FULL-C.22-CONSOLIDATED-EVIDENCE","sourceReports":{k:str(v) for k,v in paths.items()},"sourceSha256":hashes,
      "originalChecks":original,"supplementalEconomicEvidence":supplemental,"consolidatedEvidenceChecks":consolidated,"additionalEvidenceChecks":extra,
      "supportedEconomicEvidencePassed":supported,"originalQualificationPassed":f["category4GreenSupportedResearchScope"],"originalQualificationModified":False,
      "historicalPoolSupplyIndependentlyAnchored":strict_lp,"category4GreenSupportedResearchScope":False,
      "executionReady":False,"coverageComplete":False,"rpcRequests":0,
      "limitations":["Consolidation is not a new prospective holdout or a production decoder update.",
        "AMM 7 positive and one expected rejection, not 8 positive; original curve population incomplete, separate 4-curve coverage exact; original flags retained.",
        "LP 22 zero-fee native settlements and binary layout exact; historical counter values are inferred ranges, not independent historical state. Nonzero-fee variants excluded.",
        "Historical contradictory development snapshot and unsupported routes remain documented; no global execution or coverage claim.",
        "Original full qualification remains incomplete; supportedEconomicEvidencePassed is a distinct evidence status."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:json.dump(result,out,indent=2)
    print(json.dumps({k:v for k,v in result.items() if k not in ("sourceReports","sourceSha256","originalChecks")}|{"report":str(args.output)},indent=2))
    return 0 if supported else 1
if __name__=="__main__":raise SystemExit(main())
