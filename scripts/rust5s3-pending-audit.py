#!/usr/bin/env python3
"""Exact pending-event dependency inventory at one read-only SQLite snapshot.
Run offline for the full inventory; no changes to canonical evidence or recovery."""
import argparse
import collections
import contextlib
import json
from pathlib import Path
import sqlite3
import time

SQL="""
WITH deps AS (
 SELECT dependency,count(*) AS n,min(chain_at) AS oldest,max(chain_at) AS newest,
 sum(CASE WHEN chain_at>=?1-300000 THEN 1 ELSE 0 END) AS recent
 FROM event WHERE state='PENDING' GROUP BY dependency
), classified AS (
 SELECT d.*,r.kind,r.next_at,r.last_reason,
 CASE
 WHEN d.dependency LIKE 'pool:%' AND p.address IS NOT NULL
   AND t.curve IS NOT NULL AND t.quote IS NOT NULL AND coalesce(t.supply,t.mint_supply) IS NOT NULL THEN 'READY_TO_REPROJECT'
 WHEN d.dependency LIKE 'mint:%' AND t.curve IS NOT NULL AND t.quote IS NOT NULL
   AND coalesce(t.supply,t.mint_supply) IS NOT NULL THEN 'READY_TO_REPROJECT'
 WHEN d.dependency LIKE 'pool:%' AND p.address IS NOT NULL THEN 'POOL_KNOWN_MINT_INCOMPLETE'
 WHEN d.dependency LIKE 'pool:%' AND r.last_reason='POOL_OUTSIDE_CANONICAL_SCOPE' THEN 'POOL_OUTSIDE_SCOPE_LAST_VERIFIED'
 WHEN d.dependency LIKE 'pool:%' AND r.last_reason='POOL_ACCOUNT_UNVERIFIED' THEN 'POOL_ACCOUNT_UNVERIFIED'
 WHEN d.dependency LIKE 'pool:%' THEN 'POOL_MAPPING_MISSING'
 WHEN d.dependency LIKE 'mint:%' THEN 'MINT_IDENTITY_INCOMPLETE'
 ELSE 'UNKNOWN_DEPENDENCY'
 END AS category
 FROM deps d
 LEFT JOIN pool p ON d.dependency LIKE 'pool:%' AND p.address=substr(d.dependency,6)
 LEFT JOIN token t ON t.mint=CASE WHEN p.address IS NOT NULL THEN p.mint WHEN d.dependency LIKE 'mint:%' THEN substr(d.dependency,6) ELSE NULL END
 LEFT JOIN recovery r ON r.kind=CASE WHEN d.dependency LIKE 'pool:%' THEN 'pool' WHEN d.dependency LIKE 'mint:%' THEN 'mint' ELSE NULL END
   AND r.key=substr(d.dependency,6)
)
SELECT dependency,n,oldest,newest,recent,kind,next_at,last_reason,category FROM classified
ORDER BY n DESC,dependency
"""
def audit(db,now):
    by_category=collections.defaultdict(lambda:{"events":0,"dependencies":0,"recentEvents":0,"historicalEvents":0,"dueDependencies":0,"scheduledDependencies":0,"missingRecoveryDependencies":0})
    top=[];oldest=None;newest=None;total=0;recent=0
    for dep,n,lo,hi,hot,kind,next_at,reason,category in db.execute(SQL,(now,)):
        total+=n;recent+=hot
        oldest=lo if oldest is None else min(oldest,lo);newest=hi if newest is None else max(newest,hi)
        d=by_category[category];d["events"]+=n;d["dependencies"]+=1;d["recentEvents"]+=hot;d["historicalEvents"]+=n-hot
        if kind is None:
            d["missingRecoveryDependencies"]+=1
        elif next_at<=now:
            d["dueDependencies"]+=1
        else:
            d["scheduledDependencies"]+=1
        if len(top)<30:
            top.append({"dependency":dep,"events":n,"recentEvents":hot,"oldestChainAtMs":lo,"newestChainAtMs":hi,
                        "lastRecoveryReason":reason,"nextRecoveryAtMs":next_at,"category":category})
    expected=db.execute("SELECT count(*) FROM event WHERE state='PENDING'").fetchone()[0]
    cached=db.execute("SELECT coalesce((SELECT n FROM event_state_count WHERE state='PENDING'),0)").fetchone()[0]
    cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    recovery=dict(db.execute("SELECT kind,count(*) FROM recovery GROUP BY kind"))
    return {"phase":"ARCH.5","scope":"EXACT_PENDING_DEPENDENCY_SNAPSHOT","asOfMs":now,"projectionCursor":cursor,
            "pendingEvents":total,"recentPendingEvents":recent,"historicalPendingEvents":total-recent,
            "oldestChainAtMs":oldest,"newestChainAtMs":newest,"byCategory":dict(by_category),"topDependencies":top,
            "recoveryJobsByKind":recovery,"actualCount":expected,"counterCount":cached,
            "classificationCountsReconcile":total==expected==cached,
            "limitations":["Last verified outside-scope reason is current recorded recovery evidence, not a permanent exclusion.",
                "READY_TO_REPROJECT means identity dependencies exist; native admission can still reject the event.",
                "Recent age is event timestamp, not recovery age. This inventory does not change state, replay trades, or prove coverage."]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists():
        p.error("output already exists")
    path=a.directory/"meme-token-v1.sqlite"
    if not path.is_file() or path.is_symlink():
        p.error("missing or unsafe token index")
    start=time.monotonic()
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0] not in (4,5,6):
            p.error("foreign projection schema")
        db.execute("BEGIN")
        result=audit(db,int(time.time()*1000));db.rollback()
    result["elapsedSeconds"]=time.monotonic()-start
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:
        json.dump(result,out,indent=2,allow_nan=False)
    print(json.dumps(result,indent=2))
    return 0 if result["classificationCountsReconcile"] else 1
if __name__=="__main__":
    raise SystemExit(main())
