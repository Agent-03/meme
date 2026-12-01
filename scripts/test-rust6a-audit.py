#!/usr/bin/env python3
"""Deterministic registry audit fixtures; not historical market research."""
import importlib.util
from pathlib import Path
import sqlite3
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust6a-audit.py"))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
class RegistryAudit(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        self.db.executescript("""
        ATTACH DATABASE ':memory:' AS legacy;
        ATTACH DATABASE ':memory:' AS live;
        CREATE TABLE legacy.receipts(id INTEGER PRIMARY KEY,sha256 TEXT);
        CREATE TABLE live.location(id INTEGER PRIMARY KEY,sha256 TEXT);
        INSERT INTO legacy.receipts VALUES(1,'h1');
        INSERT INTO live.location VALUES(2,'h2'),(3,'h3');
        CREATE TABLE checkpoint(id INTEGER,cursor INTEGER,hash TEXT);
        INSERT INTO checkpoint VALUES(1,3,'h3');
        CREATE TABLE lifecycle_meta(id INTEGER,baseline_cursor INTEGER,baseline_hash TEXT,initialized_at_ms INTEGER);
        INSERT INTO lifecycle_meta VALUES(1,1,'h1',100);
        CREATE TABLE token(mint TEXT,identity_source TEXT,quote TEXT,launch_at INTEGER,complete_slot INTEGER);
        INSERT INTO token VALUES('mint','NATIVE_CREATE_EVENT','SOL',200,NULL);
        CREATE TABLE pool(address TEXT,mint TEXT,slot INTEGER);
        INSERT INTO pool VALUES('pool','poolonly',1);
        CREATE TABLE lifecycle_registry(mint TEXT,registered_at_ms INTEGER,registration_cursor INTEGER,registration_kind TEXT,monitoring_state TEXT);
        INSERT INTO lifecycle_registry VALUES('poolonly',100,1,'BASELINE','UNCLASSIFIED'),('mint',300,2,'LIVE_EVIDENCE','UNCLASSIFIED');
        CREATE TABLE lifecycle_history(id INTEGER,mint TEXT,recorded_at_ms INTEGER,source_cursor INTEGER,evidence_kind TEXT,
         evidence_event_key TEXT,evidence_received_at_ms INTEGER,evidence_slot INTEGER,has_token INTEGER,identity_source TEXT,
         quote_mint TEXT,launch_at_ms INTEGER,complete_slot INTEGER,pool_count INTEGER,first_pool_slot INTEGER);
        INSERT INTO lifecycle_history VALUES(1,'poolonly',100,1,'BASELINE',NULL,NULL,NULL,0,NULL,NULL,NULL,NULL,1,1);
        INSERT INTO lifecycle_history VALUES(2,'mint',300,2,'NATIVE_CREATE_EVENT','e',250,2,1,'NATIVE_CREATE_EVENT','SOL',200,NULL,0,NULL);
        CREATE TABLE event(key TEXT,receipt_id INTEGER,received INTEGER,slot INTEGER,program TEXT,name TEXT,state TEXT,body TEXT);
        INSERT INTO event VALUES('e',2,250,2,'pumpfun','CreateEvent','IDENTITY','{"fields":{"mint":"mint"}}');
        """)
    def tearDown(self):
        self.db.close()
    def test_valid_registry(self):
        report=audit.inventory(self.db)
        self.assertTrue(all(report["checks"].values()),report)
    def test_missing_history_even_with_unchanged_facts(self):
        self.db.execute("INSERT INTO event VALUES('other',3,300,3,'pumpfun','CompleteEvent','LIFECYCLE','{}')")
        self.assertFalse(audit.inventory(self.db)["checks"]["allPostBaselineAcceptedEventsRecorded"])
    def test_current_facts_and_missing_mint(self):
        self.db.execute("UPDATE token SET complete_slot=3 WHERE mint='mint'")
        self.assertFalse(audit.inventory(self.db)["checks"]["factsMatchCanonical"])
        self.db.execute("INSERT INTO pool VALUES('other','othermint',3)")
        self.assertFalse(audit.inventory(self.db)["checks"]["registryComplete"])
    def test_event_reference_and_boundary(self):
        self.db.execute("UPDATE event SET body='{}'")
        self.assertFalse(audit.inventory(self.db)["checks"]["acceptedEventEvidenceMatches"])
        self.db.execute("DELETE FROM live.location WHERE id=2")
        self.assertFalse(audit.inventory(self.db)["checks"]["sourceReferencesExist"])
if __name__=="__main__":
    unittest.main()
