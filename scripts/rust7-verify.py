#!/usr/bin/env python3
"""Consolidated offline regression, using existing evidence only."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--research",type=Path,required=True);p.add_argument("--holdout",type=Path,required=True);p.add_argument("--output-dir",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));a=p.parse_args()
    if a.output_dir.exists() or a.output_dir.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    a.output_dir.mkdir(parents=True);scripts=Path(__file__).resolve().parent
    steps={}
    def run(name,file,args):
        result=subprocess.run([sys.executable,str(scripts/file),*args],check=False)
        steps[name]=result.returncode
        return result.returncode==0
    for t in sorted(scripts.glob("test-rust7*.py")):run(t.stem,t.name,[])
    common=["--research",str(a.research),"--directory",str(a.directory)]
    for name,file in (("reserve","rust7a-audit.py"),("fees","rust7d-reconcile.py"),("amounts","rust7d-amounts.py"),("exceptions","rust7d-exceptions.py"),("sizing","rust7ef-sizing.py"),("mayhem","rust7m-exit.py")):
        args=common+["--output",str(a.output_dir/(name+".json"))]
        if name=="mayhem":args+=["--holdout",str(a.holdout)]
        run(name,file,args)
    if steps["sizing"]==0:run("sizingAudit","rust7ef-audit.py",["--research",str(a.research),"--sizing",str(a.output_dir/"sizing.json"),"--output",str(a.output_dir/"sizing-audit.json")])
    else:steps["sizingAudit"]=-1
    if steps["mayhem"]==0:run("mayhemAudit","rust7m-exit-audit.py",common+["--holdout",str(a.holdout),"--sizing",str(a.output_dir/"mayhem.json"),"--output",str(a.output_dir/"mayhem-audit.json")])
    else:steps["mayhemAudit"]=-1
    out={"phase":"RUST.7-HISTORICAL-REGRESSION","passed":all(v==0 for v in steps.values()),"steps":steps,"coverageComplete":False,"executionReady":False,"limitations":["Regression of existing historical evidence, not new forward validation. Diagnostic passes do not erase documented pricing exceptions.","Full 7G deterioration, 7H migration, 7I execution, 7J sustained acceptance remain open."]}
    (a.output_dir/"summary.json").write_text(json.dumps(out,indent=2));print(json.dumps(out,indent=2));return 0 if out["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
