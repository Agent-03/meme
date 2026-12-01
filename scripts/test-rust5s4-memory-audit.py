#!/usr/bin/env python3
"""MEM acceptance tooling control fixtures, not market research."""
import importlib.util
from pathlib import Path
import sqlite3
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust5s3-audit.py"))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
class MemoryAudit(unittest.TestCase):
    def test_full_window_counts_watermark_and_boundaries(self):
        db=sqlite3.connect(":memory:")
        db.execute("CREATE TABLE trade(chain_at INTEGER)")
        db.executemany("INSERT INTO trade VALUES(?)",[(670000,),(700000,),(1000000,),(1000001,),(669999,),(900000,)])
        status={"asOfMs":1000000,"canonicalRowid":5,"canonicalRetainedTrades":3,"canonicalTrades":2}
        self.assertTrue(audit.full_window_counts(db,status)["passed"])
        status["canonicalRetainedTrades"]=2
        self.assertFalse(audit.full_window_counts(db,status)["passed"])
        db.close()
    def test_old_revision_cannot_pass(self):
        checks,_=audit.memory_gates([{"hot":{}}],[],300)
        self.assertFalse(checks["memoryRevisionAvailable"])
    def test_capacity_gate_does_not_ignore_omissions(self):
        limits=dict(audit.MEM_LIMITS)
        zero={k:0 for k in audit.MEM_STRUCTURES}
        hot={"memoryRevision":"MEM.1-8","retainedWindowMs":330000,"limits":limits,"capacityByStructure":dict(zero),
             "capacityEvictions":0,"occupancy":dict(zero),"peakOccupancy":dict(zero),"indexCardinalityConsistent":True,
             "canonicalReseedRequired":False,"rssBytes":100,"peakRssBytes":200,"estimatedIndexBytes":100,
             "canonicalWithoutCandidate":0,"canonicalReseedAttempts":0,"canonicalReseedInsertions":0,
             "expiredSignatures":0,"expiredCandidates":0,"expiredCanonical":0}
        checks,_=audit.memory_gates([{"hot":hot}],[{"fullWindowCounts":{"passed":True}}],300)
        self.assertTrue(all(checks.values()))
        hot["capacityEvictions"]=1;hot["capacityByStructure"]["signatures"]=1
        checks,_=audit.memory_gates([{"hot":hot}],[{"fullWindowCounts":{"passed":True}}],300)
        self.assertTrue(checks["allCapacityReasonsReconcile"]);self.assertFalse(checks["zeroCapacityLoss"])
if __name__=="__main__":
    unittest.main()
