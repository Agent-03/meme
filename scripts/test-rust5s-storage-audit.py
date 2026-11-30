#!/usr/bin/env python3
"""Deterministic audit plumbing fixtures only, not market data."""
import hashlib
import importlib.util
import json
import sqlite3
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust5s-storage-audit.py"))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

class AuditTest(unittest.TestCase):
    def test_bounded_sample_and_overlap(self):
        db=sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE receipts(id INTEGER PRIMARY KEY,sha256 TEXT,kind TEXT,signature TEXT,slot TEXT,raw BLOB,report_json TEXT,event_count INTEGER,decode_status TEXT); CREATE TABLE events(receipt_id INTEGER,program TEXT,event_json TEXT,payload_hex TEXT,name TEXT,schema_blob TEXT);")
        for i in range(1,5):
            raw=json.dumps({"type":"program_log","observedSuccess":False,"program":"pumpfun","err":{"fixture":1},"logs":["fixture"],"wire":"fixture","at":i}).encode()
            db.execute("INSERT INTO receipts VALUES(?,?,'program_log','sig','slot',?,NULL,0,'NOT_ELIGIBLE')",(i,hashlib.sha256(raw).hexdigest(),raw))
        result=audit.raw_audit(db,3,False,0)
        self.assertEqual(result["totals"]["receipts"],3)
        self.assertEqual(result["sameProgramLogRepeatCandidates"]["unchanged"],2)
        self.assertEqual(result["rawHashMismatches"],0)
        self.assertTrue(result["eventCountMatches"])
        self.assertTrue(result["completedAnchoredRange"])
        self.assertGreater(result["totals"]["estimatedFramedGzipBytes"],0)
        db.close()
    def test_state_comparison_ignores_receipt_time_not_account_data(self):
        a={"key":"fixture","addresses":["a"],"at":1,"result":{"context":{"slot":1},"value":[{"lamports":10}]}}
        b={**a,"at":2,"result":{"context":{"slot":2},"value":[{"lamports":10}]}}
        self.assertEqual(audit.state_identity("rust_token_account_recovery:mint",a),audit.state_identity("rust_token_account_recovery:mint",b))
        b["result"]["value"][0]["lamports"]=11
        self.assertNotEqual(audit.state_identity("rust_token_account_recovery:mint",a),audit.state_identity("rust_token_account_recovery:mint",b))
    def test_hash_corruption_is_reported(self):
        db=sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE receipts(id INTEGER PRIMARY KEY,sha256 TEXT,kind TEXT,signature TEXT,slot TEXT,raw BLOB,report_json TEXT,event_count INTEGER,decode_status TEXT); CREATE TABLE events(receipt_id INTEGER,program TEXT,event_json TEXT,payload_hex TEXT,name TEXT,schema_blob TEXT);")
        db.execute("INSERT INTO receipts VALUES(1,?,'untyped',NULL,NULL,?,NULL,1,'DECODED')",("0"*64,b"{}"))
        result=audit.raw_audit(db,1,True,0)
        self.assertEqual(result["rawHashMismatches"],1)
        self.assertFalse(result["eventCountMatches"])
        db.close()

if __name__=="__main__":
    unittest.main()
