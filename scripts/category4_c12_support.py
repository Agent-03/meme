"""Resume the fixed C.10 independent simulation manifests without replaying passes.
All previous results remain immutable. No provider bypass, signing or submission.
"""
import time
from category4_c11_support import fingerprint,retryable,load_original

def sources(h,qualification,prior,original,kind):
    manifest,p,sha=load_original(h,qualification,prior,kind)
    original_manifest,o,original_sha=load_original(h,qualification,original,kind)
    if manifest!=original_manifest:raise ValueError("resume manifest differs from original")
    if sha!=original_sha and p.get("originalReportSha256",p.get("priorReportSha256"))!=original_sha:
        raise ValueError("resume report not bound to original")
    for report in (p,o):
        entries=report["results"]
        signatures=[x["witness"]["signature"] for x in entries]
        if len(signatures)!=len(set(signatures)):raise ValueError("duplicate prior candidate")
        for x in entries:
            if x["witness"] not in manifest["candidates"]:raise ValueError("prior candidate outside original manifest")
    return manifest,p,sha,o,original_sha

def entry_for(report,w):
    return next((x for x in report["results"] if x["witness"]==w),None)

def saved_template(identity,w,*entries):
    for entry in entries:
        tx=(entry or {}).get("rawTemplateTransaction")
        if isinstance(tx,dict) and identity(tx,w["signature"],w["slot"]):
            return tx
    return None

def can_resume(old,prior):
    if old is None:return True
    if old.get("knownScopeExact") is True:return False
    if retryable(old):return True
    if old.get("status") in ("NOT_ATTEMPTED","HTTP_429","RPC_ERROR_-32005"):return True
    # A same-bank positive/negative result may have been interrupted while
    # collecting the ancillary controls. Preserve the original evidence.
    if prior.get("rpcStopped") in ("HTTP_429","RPC_ERROR_-32005") and old.get("status") in ("MATCHED_SWAP_AND_LAMPORT_LEDGER","MATCHED_CURVE_AND_LEDGER"):
        if old.get("slippageRejectedSameSlot") is True or old.get("negativeExact") is True:return True
    return False

def pace():
    # Keep capture/positive/negative calls together; pause between attempts.
    time.sleep(2)
