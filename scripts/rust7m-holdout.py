#!/usr/bin/env python3
"""RUST.7M.4V: unchanged historical model on new transaction signatures."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--research",type=Path,required=True);p.add_argument("--mayhem",type=Path,required=True)
    p.add_argument("--development-probe",type=Path,action="append",required=True)
    p.add_argument("--output-dir",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--limit",type=int,default=12)
    a=p.parse_args()
    if not 1<=a.limit<=24:p.error("request cap must be 1-24")
    if a.output_dir.exists() or a.output_dir.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    scripts=Path(__file__).resolve().parent
    # Record model bytes before any evidence retrieval. No tuning or fallback.
    model_hash=hashlib.sha256((scripts/"rust7m-pricing.py").read_bytes()).hexdigest()
    a.output_dir.mkdir(parents=True,exist_ok=False)
    probe=a.output_dir/"probe";forensics=a.output_dir/"forensics.json";pricing=a.output_dir/"pricing.json"
    common=["--research",str(a.research),"--mayhem",str(a.mayhem),"--directory",str(a.directory)]
    steps={}
    def run(name,script,args):
        r=subprocess.run([sys.executable,str(scripts/script),*args],check=False)
        steps[name]=r.returncode;return r.returncode==0
    excluded=[arg for path in a.development_probe for arg in ("--exclude-probe",str(path))]
    ok=run("probe","rust7m-rpc-probe.py",common+["--output-dir",str(probe),"--env",str(a.env),"--limit",str(a.limit)]+excluded)
    if ok:ok=run("forensics","rust7m-forensics.py",common+["--probe",str(probe),"--output",str(forensics)])
    if ok:run("pricing","rust7m-pricing.py",["--forensics",str(forensics),"--output",str(pricing)])
    def read(path):return json.loads(path.read_text()) if path.is_file() else {}
    q=read(probe/"summary.json");f=read(forensics);r=read(pricing)
    prior=set()
    for path in a.development_probe:prior.update(v["signature"] for v in read(path/"summary.json")["results"])
    signatures=[v["signature"] for v in q.get("results",[])]
    checks={"allRequestedTransactionsRecovered":q.get("counts",{}).get("inspection:SUCCESS")==a.limit and q.get("requestsAttempted")==a.limit,
        "noDevelopmentSignatureOverlap":len(signatures)==a.limit and len(set(signatures))==a.limit and not (set(signatures)&prior),
        "allNativeFieldsAndVaultsMatched":all(f.get("counts",{}).get(k)==a.limit for k in ("canonicalExact","nativeEventCompared","curveBaseDeltaMatches:True","curveQuoteDeltaMatches:True")),
        "allFrozenPricingChecksPassed":r.get("passed") is True and r.get("transactionsCompared")==a.limit,
        "modelUnchangedDuringRun":hashlib.sha256((scripts/"rust7m-pricing.py").read_bytes()).hexdigest()==model_hash}
    report={"phase":"RUST.7M.4V","passed":all(checks.values()) and all(v==0 for v in steps.values()) and len(steps)==3,
        "checks":checks,"steps":steps,"modelSha256":model_hash,"requested":a.limit,"requestsAttempted":q.get("requestsAttempted",0),
        "selectedDistinctMints":q.get("selectedDistinctMints"),"selectedUnseenDevelopmentMints":q.get("selectedUnseenDevelopmentMints"),
        "selectedCohorts":q.get("selectedCohorts",[]),"pricingCounts":r.get("counts",{}),"pricingErrors":r.get("errors",[]),
        "coverageComplete":False,"reserveAdjustmentVerified":False,"executionReady":False,
        "limitations":["Disjoint historical transaction signatures from the same archived window, not a chronological forward test.",
                       "May reuse a token if no unseen token is available in its stratum. No population success-rate estimate.",
                       "Frozen empirical model uses recorded trade arguments and reconstructed pre-state, not a prospective user quote.",
                       "A pass does not verify reserve reset prediction, fee schedule, exit liquidity or transaction execution."]}
    (a.output_dir/"summary.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2));return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
