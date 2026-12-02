#!/usr/bin/env python3
"""Single Category 4 release test. Explicit read-only RPC + owned collector lifecycle."""
import argparse
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.request
import urllib.parse
HERE=Path(__file__).resolve().parent
APP=HERE.parent
DATA=Path("/srv/meme-radar/data/rust3")
RESEARCH=Path("/srv/meme-radar/research")
DEV=RESEARCH/"category4-accounting-20261202-021504"
OLD=RESEARCH/"category4-qualification-20261202-034014"
BACKFILL=OLD/"swap-backfill-20261202-045031"
def read(path):
    return json.loads(path.read_text())
def save(path,value):
    with path.open("x") as f:json.dump(value,f,indent=2);f.write("\n")
def cursor(directory):
    with sqlite3.connect((directory/"meme-token-v1.sqlite").resolve().as_uri()+"?mode=ro",uri=True,timeout=5) as db:
        return db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
def get(route):
    with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/"+route,timeout=15) as r:return json.load(r)
def no_engine():
    return subprocess.run(["pgrep","-x","meme-engine"],stdout=subprocess.DEVNULL).returncode==1
def discover(research,holdout):
    # Bind original historical artifacts by phase and source cursor, not by
    # selecting whichever regression happens to pass. Explicit paths override.
    if holdout is None:
        paths=sorted(RESEARCH.rglob("summary.json"))
        for p in paths[:2000]:
            try:
                z=read(p)
                if z.get("phase")=="RUST.7M.4V" and (p.parent/"probe/summary.json").is_file() and (p.parent/"pricing.json").is_file():
                    holdout=p;break
            except (ValueError,OSError,TypeError):continue
    if holdout is None:return None,None
    source=read(holdout.parent/"pricing.json")["sourceCursor"]
    if research is None:
        for p in sorted(RESEARCH.rglob("research.jsonl"))[:500]:
            try:
                with p.open("rb") as f:
                    f.seek(max(0,p.stat().st_size-262144));rows=f.read().splitlines()
                z=json.loads(rows[-1])
                if z.get("type")=="SUMMARY" and z.get("phase")=="RUST.7A-C" and z.get("projectionCursor")==source:research=p;break
            except (ValueError,OSError,IndexError,TypeError):continue
    return research,holdout
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root",type=Path,required=True);p.add_argument("--directory",type=Path,default=DATA)
    p.add_argument("--historical-research",type=Path);p.add_argument("--mayhem-holdout",type=Path)
    p.add_argument("--historical-migration-asof-ms",type=int)
    p.add_argument("--execute",action="store_true");args=p.parse_args()
    if not args.execute:p.error("explicit --execute authorizes collector and bounded read-only RPC")
    if args.root.exists() or args.root.resolve().is_relative_to(args.directory.resolve()):p.error("new research root required")
    if args.directory.resolve()!=DATA.resolve():p.error("release fixed to existing research archive")
    if not no_engine():p.error("stop existing meme-engine first; runner never stops someone else's process")
    if subprocess.run(["mountpoint","-q","/srv/meme-radar"]).returncode:p.error("required data mount unavailable")
    if subprocess.check_output(["git","status","--porcelain","--untracked-files=no"],cwd=APP,text=True).strip():p.error("tracked source must be clean")
    root=args.root.resolve();root.mkdir(parents=True);os.chdir(APP)
    head=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
    checks={};steps={};errors=[];process=None;engine_log=None;source_paths={};stop_ok=False;cancelled=False
    def run(name,command):
        print("START",name,flush=True)
        with (root/(name+".log")).open("x") as out:
            r=subprocess.run([str(x) for x in command],stdout=out,stderr=subprocess.STDOUT)
        steps[name]=r.returncode;print("END",name,r.returncode,flush=True);return r.returncode==0
    def py(name,file,*opts):
        return run(name,[sys.executable,HERE/file,*opts])
    def evidence(path,key):
        try:return read(path).get(key) is True
        except (OSError,ValueError,AttributeError):return False
    def wait_ready():
        for _ in range(300):
            if process.poll() is not None:raise RuntimeError("collector exited")
            try:
                hot=get("hot-memory");ing=get("ingestion")
                if hot["healthy"] and hot["seeded"] and hot["enabled"] and ing.get("collectionReady") is True:return
            except (OSError,ValueError,KeyError):pass
            time.sleep(2)
        raise RuntimeError("collector not ready within fixed startup bound")
    def wait_cohort(path):
        target=read(path/"plan.json")["throughInclusive"]
        for _ in range(900):
            if process.poll() is not None:raise RuntimeError("collector exited")
            if cursor(args.directory)[0]>=target:return True
            time.sleep(2)
        return False
    try:
        build=True
        for name,cmd in (("rust-tests",["cargo","test","--workspace","--locked"]),
                         ("rust-clippy",["cargo","clippy","--workspace","--all-targets","--locked","--","-D","warnings"]),
                         ("rust-release",["cargo","build","--workspace","--release","--locked"])):
            if not run(name,cmd):build=False;break
        checks["workspaceBuildAndStrictLint"]=build
        if not build:raise RuntimeError("build or lint failed; no collector started")
        tests=[]
        for t in sorted(HERE.glob("test-category4*.py"))+sorted(HERE.glob("test-rust5s*.py")):
            tests.append(py(t.stem,t.name))
        checks["pythonRegression"]=bool(tests) and all(tests)
        if not checks["pythonRegression"]:raise RuntimeError("Python regression failed; no collector started")
        common=["--directory",args.directory]
        post=root/"post-repair"
        py("post-repair","category4-post-repair.py",*common,"--development",DEV,"--qualification",OLD,"--backfill",BACKFILL,"--root",post)
        try:
            pr=read(post/"report.json");checks["historicalFiveFieldReplay"]=pr["fiveFieldExactIntervals"]==3
            checks["historicalPendingAndRefusedInventoried"]=pr["pending"]["events"]==405 and len(pr["refused"])==3
        except (OSError,ValueError,KeyError):checks["historicalFiveFieldReplay"]=checks["historicalPendingAndRefusedInventoried"]=False
        checks["sequentialArithmeticParity"]=py("sequential","rust7i-sequential-parity.py",*common,"--output",root/"sequential.json") and evidence(root/"sequential.json","arithmeticParityPassed")
        research,holdout=discover(args.historical_research,args.mayhem_holdout)
        if research is not None and holdout is not None:
            source_paths={"research":str(research),"mayhemHoldout":str(holdout)}
            checks["historicalRegression"]=py("historical-regression","rust7-verify.py",*common,"--research",research,"--holdout",holdout,"--output-dir",root/"historical") and evidence(root/"historical/summary.json","passed")
            checks["historicalDeterioration"]=py("historical-7g","rust7g-audit.py",*common,"--research",research,"--output",root/"historical-7g.json") and evidence(root/"historical-7g.json","passed")
            anchor=["--as-of-ms",args.historical_migration_asof_ms] if args.historical_migration_asof_ms else ["--research",research]
            checks["historicalMigration"]=py("historical-7h","rust7h-audit.py",*common,*anchor,"--output",root/"historical-7h.json") and evidence(root/"historical-7h.json","passed")
        else:
            errors.append("Original historical research/Mayhem holdout not found; supply exact paths on a later explicit run.")
            for key in ("historicalRegression","historicalDeterioration","historicalMigration"):checks[key]=False
        if not no_engine():raise RuntimeError("another engine appeared; refusing start")
        engine_log=(root/"collector.log").open("x")
        env=os.environ.copy();env.update(RUST_LIVE_ENABLED="1",RUST_HELIUS_MODE="logs",RUST_STORAGE_DIR=str(args.directory),PORT="8788")
        process=subprocess.Popen([str(APP/"target/release/meme-engine")],env=env,stdout=engine_log,stderr=subprocess.STDOUT)
        print("Collector started by release runner, PID",process.pid,flush=True)
        wait_ready()
        reserve=root/"reserve-cohort"
        if not py("freeze-reserve","category4-prospective-v2.py","freeze",*common,"--development",DEV,"--root",reserve):raise RuntimeError("reserve freeze failed")
        # No heavy forensic or explicit simulation RPC during sustained audit.
        py("sustained","rust5s3-audit.py",*common,"--seconds",1800,"--interval",5,"--require-mem","--output",root/"sustained.json")
        try:
            v=read(root/"sustained.json")
            checks["sustainedArchiveMemoryAcceptance"]=all(v.get(k) is True for k in ("arch8Passed","mem5mPassed","sustainedHardeningGatePassed","queueAndGapGatePassed"))
        except (OSError,ValueError):checks["sustainedArchiveMemoryAcceptance"]=False
        checks["liveLiquidityParity"]=py("live-liquidity","rust7-production-audit.py",*common,"--output",root/"live-liquidity.json") and evidence(root/"live-liquidity.json","passed")
        checks["liveDeterioration"]=py("live-7g","rust7g-audit.py",*common,"--output",root/"live-7g.json") and evidence(root/"live-7g.json","passed")
        checks["liveMigration"]=py("live-7h","rust7h-audit.py",*common,"--output",root/"live-7h.json") and evidence(root/"live-7h.json","passed")
        try:
            vals=[];mint="EMji7tq1468hVcoqUXSuGfMKWN7QQaZ8QhBCeESpump";pool="EuALFTvNP3yr8k8rqzvMM8w9S1ZKoh6N4adJiGLo9r67"
            for side,amount in (("buy_budget","1000000000"),("sell_base","100000000000")):
                cli=json.loads(subprocess.check_output([str(APP/"target/release/meme-quote-research"),str(args.directory),"1796174732025",mint,pool,side,amount,"20,93,0,0","external"],timeout=60))
                api=get("liquidity/quote-research?"+urllib.parse.urlencode({"mint":mint,"pool":pool,"side":side,"amount_raw":amount,"rates":"20,93,0,0","routing":"external","as_of_ms":1796174732025}))
                # The live writer can advance between reads. Compare the same
                # fixed as-of anchor and economic fields, independently bind
                # each returned cursor/hash to retained archive evidence.
                def bound(v):
                    path=args.directory/"meme-live-locator-v1.sqlite"
                    with sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True) as db:
                        row=db.execute("SELECT sha256 FROM location WHERE id=?",(v["projectionCursor"],)).fetchone()
                    return row is not None and row[0]==v["checkpointHash"]
                strip=lambda v:{k:x for k,x in v.items() if k not in ("projectionCursor","checkpointHash")}
                vals.append({"side":side,"exact":bound(cli) and bound(api) and cli["status"]=="CONDITIONAL_RESEARCH_QUOTE" and strip(cli)==strip(api),"cli":cli,"api":api})
            save(root/"quote-api-parity.json",vals);checks["quoteApiParity"]=all(v["exact"] for v in vals)
        except Exception as exc:errors.append("quote API parity: "+type(exc).__name__);checks["quoteApiParity"]=False
        if not wait_cohort(reserve):raise RuntimeError("reserve cohort incomplete within bound")
        quote=root/"quote-cohort"
        if not py("freeze-quotes","category4-prospective-v2.py","freeze",*common,"--development",DEV,"--root",quote):raise RuntimeError("quote freeze failed")
        if not wait_cohort(quote):raise RuntimeError("quote cohort incomplete within bound")
        # Separate later cohort, freeze selection manifests before first RPC.
        ca=root/"curve";am=root/"amm"
        for name,file,dest in (("plan-curve","category4-independent-curve.py",ca),("plan-amm","category4-independent-economics.py",am)):
            py(name,file,*common,"--qualification",quote,"--root",dest)
        if steps.get("plan-curve")==0:py("native-curve","category4-independent-curve.py",*common,"--qualification",quote,"--root",ca,"--execute")
        if steps.get("plan-amm")==0:py("native-amm","category4-independent-economics.py",*common,"--qualification",quote,"--root",am,"--execute")
        checks["independentCurveSimulation"]=evidence(ca/"report.json","independentCurveSimulationPassed")
        checks["independentAmmSimulation"]=evidence(am/"report.json","independentAmmKnownScopePassed")
        py("network-costs","category4-network-costs.py","--development",DEV,"--output",root/"network.json","--execute")
        checks["networkFeeAndTipComponents"]=evidence(root/"network.json","priorityFeeAndTipQualificationPassed")
    except (Exception,KeyboardInterrupt) as exc:
        cancelled=isinstance(exc,KeyboardInterrupt)
        errors.append(type(exc).__name__+": "+str(exc)[:500])
    finally:
        if process is not None:
            if process.poll() is None:process.send_signal(signal.SIGTERM)
            try:stop_ok=process.wait(timeout=120)==0
            except subprocess.TimeoutExpired:errors.append("Owned collector did not stop cleanly; no forced kill; inspect PID "+str(process.pid))
        if engine_log is not None:engine_log.close()
    checks["collectorStoppedCleanly"]=stop_ok
    # Offline qualification can proceed even when a separate simulation or
    # sustained gate fails. Do not repair or rewrite a prospective cohort.
    if not cancelled and stop_ok and no_engine() and (root/"reserve-cohort/plan.json").is_file():
        try:
            reserve=root/"reserve-cohort";plan=read(reserve/"plan.json")
            if cursor(args.directory)[0]>=plan["throughInclusive"]:
                py("reserve-qualification","category4-prospective-v2.py","run",*common,"--development",DEV,"--root",reserve,"--execute")
                checks["prospectiveReserveQualification"]=evidence(reserve/"report.json","prospectiveReserveGatePassed")
                q=read(reserve/"report.json") if (reserve/"report.json").exists() else {}
                if q:
                    lo,hi,sha=plan["afterExclusive"],plan["throughInclusive"],q["plan"]["checkpointHash"]
                    # The exact live admission implementation should have no
                    # recoverable omitted scoped swaps in this fresh range.
                    path=root/"fresh-admission-check.json"
                    with path.open("x") as f:
                        proc=subprocess.run([str(APP/"target/release/meme-swap-repair-range"),str(args.directory),"--check",str(lo),str(hi),sha],stdout=f,stderr=subprocess.PIPE,text=True)
                    steps["fresh-admission"]=proc.returncode
                    if proc.returncode==0:
                        counts=read(path)["counts"];checks["liveProjectionRecoveryParity"]=counts.get("insertedEvents",0)==0 and counts.get("refusedReceipts",0)==0
                    else:errors.append("fresh admission check: "+proc.stderr[:300])
        except Exception as exc:errors.append("offline reserve stage: "+type(exc).__name__+": "+str(exc)[:300])
    required=("workspaceBuildAndStrictLint","pythonRegression","historicalFiveFieldReplay","historicalPendingAndRefusedInventoried",
        "sequentialArithmeticParity","historicalRegression","historicalDeterioration","historicalMigration","sustainedArchiveMemoryAcceptance",
        "liveLiquidityParity","liveDeterioration","liveMigration","quoteApiParity","independentCurveSimulation","independentAmmSimulation",
        "networkFeeAndTipComponents","collectorStoppedCleanly","prospectiveReserveQualification","liveProjectionRecoveryParity")
    for key in required:checks.setdefault(key,False)
    checks["sourceCommitUnchanged"]=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()==head and not subprocess.check_output(["git","status","--porcelain","--untracked-files=no"],text=True).strip()
    out={"phase":"RUST.4-FULL-FINAL","sourceCommit":head,"historicalSources":source_paths,"checks":checks,
         "blockers":[k for k,v in checks.items() if not v],"stageExitCodes":steps,"errors":errors,
         "category4GreenSupportedResearchScope":all(checks.values()) and not errors,"executionReady":False,"coverageComplete":False,
         "limitations":["Green is supported research scope only, never authorization for real-capital execution; unsupported routes, opaque fields, historic archive outside selected repair, provider coverage and relay inclusion remain separate.",
         "Native quote/curve selection fixed before RPC; insufficient current bank matches and absent cohorts are real blockers, not reasons to replace cases.",
         "Runner owns and stops only its collector, preserves all reports/logs and does not apply retrospective repairs. Collector remains stopped after completion."]}
    save(root/"final-summary.json",out);print(json.dumps(out|{"report":str(root/"final-summary.json")},indent=2),flush=True)
    return 0 if out["category4GreenSupportedResearchScope"] else 1
if __name__=="__main__":raise SystemExit(main())
