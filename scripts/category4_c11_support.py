"""Bind supplemental tests to the original C.10 frozen source and binaries.
New research harnesses do not replace the frozen qualification report.
"""
import hashlib
import json
from pathlib import Path
import subprocess
ROOT=Path(__file__).resolve().parent.parent
REV="1b14f80c107538374631d39d51a1260c404c16fc"
def fingerprint(q,args):
    paths=subprocess.check_output(["git","ls-tree","-r","--name-only",REV,"--","scripts","rust","Cargo.toml","Cargo.lock"],cwd=ROOT,text=True).splitlines()
    hashes={p:q.h.digest((ROOT/p).read_bytes()) for p in paths if p.endswith((".py",".rs",".json",".toml",".lock"))}
    hashes["extractor:holdout"]=q.h.digest(args.binary.read_bytes())
    hashes["extractor:native"]=q.h.digest(args.native_binary.read_bytes())
    return {"legacyModelSha256":q.nr.freeze(),"sourceAndBinarySha256":q.h.digest(q.h.stable(hashes))}
def retryable(z):
    # Only transport/bank coherence may be retried. Never retry a same-bank
    # arithmetic or instruction discrepancy to select a favorable result.
    if z.get("status")=="RPC_ERROR_-32016" or z.get("negativeStatus")=="RPC_ERROR_-32016":return True
    slot=z.get("preSlot")
    if type(slot)!=int:return False
    for key in ("rawSimulation","rawNegativeSimulation"):
        raw=z.get(key)
        if isinstance(raw,dict):
            bank=raw.get("context",{}).get("slot")
            if type(bank)==int and bank!=slot:return True
    return False
def load_original(h,qualification,prior,kind):
    plan_path=qualification/"plan.json";mp=prior/"manifest.json";rp=prior/"report.json"
    manifest=h.read_json(mp);report=h.read_json(rp)
    if manifest["planSha256"]!=h.digest(plan_path.read_bytes()) or report["manifestSha256"]!=h.digest(mp.read_bytes()):raise ValueError("original manifest/report binding mismatch")
    if kind=="curve" and manifest["phase"]!="RUST.4-FULL-C.4R-PLAN" or kind=="amm" and manifest["phase"]!="RUST.4-FULL-C.3R-PLAN":raise ValueError("wrong source manifest")
    return manifest,report,h.digest(rp.read_bytes())
