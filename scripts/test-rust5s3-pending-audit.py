#!/usr/bin/env python3
"""Control fixtures for classification only, not simulated market research."""
import importlib.util
from pathlib import Path
import sqlite3
import unittest
spec=importlib.util.spec_from_file_location("pending",Path(__file__).with_name("rust5s3-pending-audit.py"))
pending=importlib.util.module_from_spec(spec)
spec.loader.exec_module(pending)
class PendingAudit(unittest.TestCase):
    def test_partition_counts(self):
        db=sqlite3.connect(":memory:")
        db.executescript("""
        CREATE TABLE event(state TEXT,dependency TEXT,chain_at INTEGER);
        CREATE TABLE token(mint TEXT PRIMARY KEY,curve TEXT,quote TEXT,supply TEXT,mint_supply TEXT);
        CREATE TABLE pool(address TEXT PRIMARY KEY,mint TEXT);
        CREATE TABLE recovery(kind TEXT,key TEXT,next_at INTEGER,last_reason TEXT);
        CREATE TABLE event_state_count(state TEXT,n INTEGER);
        CREATE TABLE checkpoint(id INTEGER,cursor INTEGER);
        INSERT INTO checkpoint VALUES(1,42);
        INSERT INTO event_state_count VALUES('PENDING',7);
        INSERT INTO token VALUES('m','c','q','1',NULL);
        INSERT INTO pool VALUES('ready','m'),('known','missing');
        INSERT INTO event VALUES('PENDING','pool:ready',999900),('PENDING','pool:outside',100),('PENDING','pool:known',999900),
         ('PENDING','mint:missing',999900),('PENDING','mint:m',100),('PENDING','pool:unverified',100),('PENDING','pool:missing',100),
         ('TRADE',NULL,999900);
        INSERT INTO recovery VALUES('pool','outside',1000001,'POOL_OUTSIDE_CANONICAL_SCOPE'),('pool','unverified',1000001,'POOL_ACCOUNT_UNVERIFIED');
        """)
        result=pending.audit(db,1000000)
        self.assertTrue(result["classificationCountsReconcile"])
        self.assertEqual(result["recentPendingEvents"],3)
        self.assertEqual(result["byCategory"]["READY_TO_REPROJECT"]["events"],2)
        self.assertEqual(result["byCategory"]["POOL_OUTSIDE_SCOPE_LAST_VERIFIED"]["events"],1)
        self.assertEqual(result["byCategory"]["POOL_KNOWN_MINT_INCOMPLETE"]["events"],1)
        self.assertEqual(result["byCategory"]["MINT_IDENTITY_INCOMPLETE"]["events"],1)
        self.assertEqual(result["byCategory"]["POOL_ACCOUNT_UNVERIFIED"]["events"],1)
        self.assertEqual(result["byCategory"]["POOL_MAPPING_MISSING"]["events"],1)
        db.execute("UPDATE event_state_count SET n=8")
        self.assertFalse(pending.audit(db,1000000)["classificationCountsReconcile"])
        db.close()
if __name__=="__main__":
    unittest.main()
