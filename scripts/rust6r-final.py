#!/usr/bin/env python3
"""RUST.6R.A–E: explicit operator-run offline and live acceptance.
Owns a temporary collector; shuts it down cleanly when the test finishes.
Does not authorize retirement, trading, or broader account throttling.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.request

APP=Path(__file__).resolve().parent.parent
BASE="http://127.0.0.1:8788/api/mi/"
def get(name):
    with urllib.request.urlopen(BASE+name,timeout=8) as r:return json.load(r)
def load(path):return json.loads(path.read_text())
def write(path,v):
    tmp=path.with_suffix(".tmp");tmp.write_text(json.dumps(v,indent=2,allow_nan=False)+"\n");os.replace(tmp,path)
def db_open(path):
    if not path.is_file() or path.is_symlink():raise ValueError("missing or unsafe database")
    return sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)
def telemetry(path):
    # Rust tracing fmt without ANSI. These are process-lifetime counters,
    # not claims that image requests or RPC expense have decreased.
    result=[]
    fields=("preferred_cycles","fallback_cycles","changed_cycles","cooled_selected","normal_selected","mixed_cycles")
    with path.open(errors="replace") as f:
        for line in f:
            if "RUST.6R metadata preference only" not in line:continue
            row={}
            for k in fields:
                m=re.search(r"\b"+k+r"=(\d+)\b",line)
                if m:row[k]=int(m.group(1))
            active=re.search(r"\bactive=(true|false)\b",line)
            if active and len(row)==len(fields):
                row["active"]=active.group(1)=="true";result.append(row)
    return result
def stop_child(p):
    if p is None:return True
    if p.poll() is not None:return p.returncode==0
    p.send_signal(signal.SIGINT)
    try:return p.wait(timeout=120)==0
    except subprocess.TimeoutExpired:
        p.send_signal(signal.SIGTERM)
        try:return p.wait(timeout=120)==0
        except subprocess.TimeoutExpired:return False
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True)
    p.add_argument("--historical-after",type=int,required=True)
    p.add_argument("--historical-through",type=int,required=True)
    p.add_argument("--expect-historical-events",type=int,default=14)
    p.add_argument("--quick",action="store_true",help="short regression; no live scheduler or dormancy acceptance")
    p.add_argument("--seconds",type=int,help="live duration; default 360 quick, 4200 full")
    a=p.parse_args()
    if a.seconds is None:a.seconds=360 if a.quick else 4200
    minimum=360 if a.quick else 3900
    if a.seconds<minimum or a.output_dir.exists() or a.output_dir.resolve().is_relative_to(a.directory.resolve()):
        p.error("new separate output directory and at least "+str(minimum)+" seconds required")
    if subprocess.run(["pgrep","-x","meme-engine"],stdout=subprocess.DEVNULL).returncode==0:
        p.error("stop existing meme-engine before running this controlled test")
    try:
        get("status")
    except OSError:pass
    else:p.error("port 8788 already serving an engine")
    out=a.output_dir.resolve();out.mkdir(parents=True)
    source=a.directory.resolve();shadow_dir=out/"shadow";engine=None;worker=None;perf=None;logs=[]
    checks={};results={};failures=[];started=time.monotonic()
    def run(label,cmd,stdout=None):
        print("START",label,flush=True)
        path=out/(label+".log") if stdout is None else stdout
        with path.open("x") as f:
            status=subprocess.run([str(x) for x in cmd],cwd=APP,stdout=f,stderr=subprocess.STDOUT if stdout is None else None).returncode
        checks[label]=status==0
        if status:raise RuntimeError(label+" failed; see "+str(path))
    def script(label,name,args):
        run(label,[sys.executable,APP/"scripts"/name,"--directory",source,*args])
    def study(prefix,liq,offline=False):
        research=out/(prefix+"-research.json")
        script(prefix+"Research","rust6r-research.py",["--hours","1","--liquidity-jsonl",liq,"--output",research]+(["--offline-latest"] if offline else []))
        script(prefix+"Audit","rust6r-audit.py",["--research",research,"--output",out/(prefix+"-audit.json")])
        script(prefix+"Coverage","rust6r-coverage.py",["--research",research,"--output",out/(prefix+"-coverage.json")])
        results[prefix+"Audit"]=load(out/(prefix+"-audit.json"))
        c=load(out/(prefix+"-coverage.json"))
        results[prefix+"Coverage"]={k:v for k,v in c.items() if k!="items"}
    def replay(label,after,through):
        path=out/(label+".jsonl")
        run(label,[APP/"target/release/meme-risk-replay",source,after,through],stdout=path)
        with path.open() as f:
            last=None
            for line in f:last=line
        r=json.loads(last or "{}")
        if r.get("type")!="SUMMARY" or r.get("after")!=after or r.get("through")!=through:
            raise RuntimeError("incomplete replay "+label)
        results[label]=r
        return path
    def launch(label,cmd,env=None):
        f=(out/(label+".log")).open("x");logs.append(f)
        return subprocess.Popen([str(x) for x in cmd],cwd=APP,stdout=f,stderr=subprocess.STDOUT,env=env)
    samples=[]
    try:
        # Offline tests use the actual observed clock; no fabricated silence
        # during the operator's stopped period.
        script("pendingOffline","rust5s3-pending-audit.py",["--output",out/"pending-offline.json"])
        historical=replay("historicalLiquidity",a.historical_after,a.historical_through)
        checks["historicalLiquidityRegression"]=results["historicalLiquidity"]["liquidityEvents"]==a.expect_historical_events and not results["historicalLiquidity"].get("diagnostics",{}).get("exclusionReasons",{}).get("UNSUPPORTED_LIQUIDITY_LAYOUT",0)
        if not checks["historicalLiquidityRegression"]:raise RuntimeError("historical liquidity regression")
        study("offline",historical,True)
        env=os.environ.copy();env.update(RUST_LIVE_ENABLED="1",RUST_HELIUS_MODE="logs",RUST_STORAGE_DIR=str(source),
            RUST_LOG="info",NO_COLOR="1")
        if a.quick:
            env.pop("RUST_METADATA_PRIORITY_PLAN",None)
            # An explicit nonexistent path prevents a .env override; no preference can load.
            env["RUST_METADATA_PRIORITY_PLAN"]=str(out/"quick-disabled-plan.json")
        else:
            env["RUST_METADATA_PRIORITY_PLAN"]=str(shadow_dir/"metadata-preference.json")
        engine=launch("engine",[APP/"target/release/meme-engine"],env)
        deadline=time.monotonic()+1200
        while time.monotonic()<deadline:
            if engine.poll() is not None:raise RuntimeError("engine exited before readiness")
            try:
                s=get("status");h=get("hot-memory");i=get("ingestion")
                if s["collectionReady"] and s["tokenIndexHealthy"] and h["healthy"] and h["seeded"] and i["connected"]:break
            except (OSError,ValueError,KeyError):pass
            time.sleep(5)
        else:raise RuntimeError("readiness deadline exceeded")
        checks["collectorReady"]=True
        live_start=time.monotonic()
        # Explicit protected-token control: choose one real registered mint
        # for the test only, not a recommendation or an open position.
        with contextlib.closing(db_open(source/"meme-token-v1.sqlite")) as db:
            protected=db.execute("SELECT t.mint FROM trade t JOIN lifecycle_registry r ON r.mint=t.mint ORDER BY t.rowid DESC LIMIT 1").fetchone()
        if not protected:raise RuntimeError("no registered traded mint for protected control")
        write(out/"protected-test.json",[protected[0]])
        results["protectedTestMint"]=protected[0]
        # Over 65 minutes allows one-hour P4 eligibility and demotion repetition.
        worker=launch("shadow",[sys.executable,APP/"scripts/rust6c-shadow.py","--directory",source,"--output-dir",shadow_dir,
            "--samples",str(a.seconds//30+1),"--interval","30","--lookback-minutes","60","--protected",out/"protected-test.json"])
        previous=None;first=None;next_print=0;performed_research=False;last_progress=live_start
        while True:
            if engine.poll() is not None:raise RuntimeError("collector exited during observation")
            elapsed=time.monotonic()-live_start
            status=get("status");ing=get("ingestion");idx=get("lifecycle/status");hot=get("hot-memory")
            sample={"elapsedSeconds":elapsed,"uptimeSeconds":status["uptimeSeconds"],"cursor":idx["projectionCursor"],
                "healthy":bool(idx["healthy"] and status["collectionReady"] and ing["connected"] and hot["healthy"] and hot["seeded"]),
                "gaps":ing["coverageGaps"],"capacityEvictions":hot["capacityEvictions"]}
            samples.append(sample);write(out/"continuity.json",samples)
            if first is None:first=sample
            if not sample["healthy"] or sample["capacityEvictions"] or sample["gaps"]!=first["gaps"] or (previous and (sample["uptimeSeconds"]<previous["uptimeSeconds"] or sample["cursor"]<previous["cursor"])):
                raise RuntimeError("live continuity gate failed")
            if previous is None or sample["cursor"]>previous["cursor"]:last_progress=time.monotonic()
            if time.monotonic()-last_progress>60:raise RuntimeError("projection cursor stopped advancing for 60 seconds")
            previous=sample
            if elapsed>=next_print:
                print("LIVE",round(elapsed),"seconds cursor",sample["cursor"],flush=True);next_print+=60
            if perf is None and elapsed>=(0 if a.quick else 600):
                perf=launch("performance",[sys.executable,APP/"scripts/rust5s3-audit.py","--directory",source,
                    "--seconds","300" if a.quick else "1800","--interval","5","--require-mem","--output",out/"performance.json"])
            if perf is not None and perf.poll() not in (None,0):raise RuntimeError("performance audit failed")
            # Keep the heavier audit workload out of the 30-minute baseline.
            # Test on the same uninterrupted collector after that audit passes.
            if perf is not None and perf.poll()==0 and not performed_research:
                script("registryLive","rust6a-audit.py",["--require-live-evidence","--output",out/"registry.json"])
                script("activityLive","rust6b-audit.py",["--per-stratum","10","--research","--output",out/"activity.json"])
                through=get("lifecycle/status")["projectionCursor"]
                with contextlib.closing(db_open(source/"meme-rust-v1.sqlite")) as legacy:
                    boundary=legacy.execute("SELECT coalesce(max(id),0) FROM receipts").fetchone()[0]
                liq=replay("liveLiquidity",max(boundary,through-300000),through)
                study("live",liq)
                performed_research=True
            if worker.poll() is not None:
                if worker.returncode or elapsed<a.seconds-30:raise RuntimeError("shadow worker stopped early")
                if perf is None or perf.poll()!=0 or not performed_research:raise RuntimeError("shadow finished before other gates")
                break
            if elapsed>a.seconds+600:raise RuntimeError("shadow observation exceeded deadline")
            time.sleep(5)
        checks["continuityProgress"]=samples[-1]["cursor"]>samples[0]["cursor"] and samples[-1]["elapsedSeconds"]>=a.seconds-30
        performance=load(out/"performance.json")
        if a.quick:
            checks["fiveMinutePerformance"]=bool(performance["mem5mPassed"])
        else:
            checks["sustainedPerformance"]=bool(performance["mem5mPassed"] and performance["sustainedHardeningGatePassed"])
        script("shadowLiveAudit","rust6i-shadow-audit.py",["--shadow-dir",shadow_dir,"--output",out/"shadow-audit.json"])
        results["shadowAudit"]=load(out/"shadow-audit.json")
        final=load(shadow_dir/"latest.json")
        results["shadowFinal"]={k:final.get(k) for k in ("scanId","health","registryTokens","activeTokens","priorityCounts","riskCounts","reactivations","metadataPreferenceCandidates","workerPeakRssBytes","elapsedSeconds")}
        # Check all observed scans for P4 and reactivation; do not fabricate
        # a cohort if live behavior never produced one.
        with contextlib.closing(db_open(shadow_dir/"shadow.sqlite")) as sh:
            reports=[json.loads(v[0]) for v in sh.execute("SELECT report FROM scans ORDER BY id")]
            protected_decision=sh.execute("SELECT decision FROM current WHERE mint=?",(protected[0],)).fetchone()
        results["shadowObservation"]={"scans":len(reports),"p4EverObserved":any(v["priorityCounts"].get("P4",0)>0 for v in reports),
            "reactivationEvents":sum(v["reactivations"] for v in reports),
            "maxPriorityP4":max((v["priorityCounts"].get("P4",0) for v in reports),default=0)}
        checks["protectedPriorityObserved"]=bool(protected_decision and json.loads(protected_decision[0])["priority"]=="P0" and all(v["priorityCounts"].get("P0",0)==1 for v in reports))
        if not a.quick:
            # Worker has finished; its last plan must become stale while the
            # engine remains alive. Observe fallback rather than deleting files.
            before=telemetry(out/"engine.log")
            deadline=time.monotonic()+150
            while time.monotonic()<deadline:
                if engine.poll() is not None:raise RuntimeError("engine exited during expiry test")
                status=get("status");ing=get("ingestion");hot=get("hot-memory")
                if not (status["collectionReady"] and status["tokenIndexHealthy"] and ing["connected"] and hot["healthy"] and hot["seeded"]) or ing["coverageGaps"]!=first["gaps"] or hot["capacityEvictions"]:
                    raise RuntimeError("collector health changed during metadata expiry test")
                after=telemetry(out/"engine.log")
                if after and not after[-1]["active"] and after[-1]["fallback_cycles"]>(before[-1]["fallback_cycles"] if before else 0) and time.time_ns()//1_000_000-final["asOfMs"]>60000:break
                time.sleep(5)
            after=telemetry(out/"engine.log")
            results["scheduler"]={"samples":len(after),"last":after[-1] if after else None,"preExpiryLast":before[-1] if before else None}
            checks["metadataPlanActiveObserved"]=any(v["active"] and v["preferred_cycles"]>0 for v in after)
            checks["metadataFallbackObserved"]=bool(after and not after[-1]["active"] and after[-1]["fallback_cycles"]>(before[-1]["fallback_cycles"] if before else 0) and time.time_ns()//1_000_000-final["asOfMs"]>60000)
            results["scheduler"]["changedSelectionObserved"]=any(v["changed_cycles"]>0 for v in after)
            results["scheduler"]["mixedCandidateCyclesObserved"]=any(v["mixed_cycles"]>0 for v in after)
            # No actual policy impact is established without mixed jobs and a
            # change in selection. No automatic retirement regardless.
            checks["metadataSelectionExercised"]=results["scheduler"]["changedSelectionObserved"] and results["scheduler"]["mixedCandidateCyclesObserved"]
            checks["p4Observed"]=results["shadowObservation"]["p4EverObserved"]
            checks["reactivationObserved"]=results["shadowObservation"]["reactivationEvents"]>0
    except (Exception,KeyboardInterrupt) as exc:
        failures.append(type(exc).__name__+": "+str(exc));print(failures[-1],file=sys.stderr,flush=True)
    finally:
        for name,child in (("shadowStopped",worker),("performanceStopped",perf),("collectorCleanShutdown",engine)):
            if child is not None:checks[name]=stop_child(child)
        for f in logs:f.close()
        summary={"phase":"RUST.6R-QUICK" if a.quick else "RUST.6R-FINAL","mode":"QUICK" if a.quick else "FULL",
            "deferredChecks":["sustainedPerformance","metadataPlanActiveObserved","metadataFallbackObserved","metadataSelectionExercised","p4Observed","reactivationObserved"] if a.quick else [],
            "passed":not failures and bool(checks) and all(checks.values()),
            "checks":checks,"failures":failures,"results":results,"elapsedSeconds":time.monotonic()-started,
            "coverageComplete":False,"fraudLabelsValidated":False,"enforcementReady":False,"fullOperationalAcceptance":False,
            "retirementAuthorized":False,
            "limitations":["Pass applies only to executed gates. Quick mode does not exercise metadata preference or extended dormancy.",
                "No requirement that naturally absent canonical withdrawals appear; historical scope remains incomplete.",
                "A preference reorders bounded jobs; no demonstrated processing or RPC cost savings.",
                "A missing P4, reactivation or mixed selection cohort leaves the corresponding gate unexercised."]}
        write(out/"summary.json",summary)
        print(json.dumps(summary,indent=2),flush=True)
    return 0 if summary["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
