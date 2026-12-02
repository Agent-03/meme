import importlib.util
from pathlib import Path
import unittest
import sqlite3
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7i-counter-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_creator_pattern(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        c=p|{"creator":10,"rawQuote":920}
        z=m.isolated_sweep(p,c,{"fields":{"amount":"80","bucket":7}})
        self.assertEqual(z["pattern"],"CREATOR_COUNTER_PATTERN")
        self.assertTrue(z["positiveSingleCounterAndVaultMatch"])
        self.assertTrue(z["adjustedQuoteUnchanged"])
        self.assertFalse(z["bucketRoleVerified"])
    def test_protocol_pattern(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        z=m.isolated_sweep(p,p|{"protocol":0,"rawQuote":900},{"fields":{"amount":"100","bucket":7}})
        self.assertEqual(z["pattern"],"PROTOCOL_COUNTER_PATTERN")
    def test_unexplained_vault(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        z=m.isolated_sweep(p,p|{"protocol":0,"rawQuote":901},{"fields":{"amount":"100","bucket":0}})
        self.assertFalse(z["positiveSingleCounterAndVaultMatch"])
    def test_receipt_duplicates_preserve_occurrences(self):
        e={"name":"SweepPoolFeeEvent","payload":"abc","fields":{}}
        r={"signature":"1"*64,"slot":1,"receiptId":1,"report":{"events":[e,e],"truncated":False,"failedInvocation":False,"mixedOrderUnverified":False,"rejected":0}}
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2}])
        self.assertEqual(len(events),2);self.assertFalse(blocked);self.assertEqual(c["duplicateReceiptsCollapsed"],1)
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2,"report":r["report"]|{"events":[e]}}])
        self.assertFalse(events);self.assertEqual(len(blocked),2)
    def test_archive_slot_normalization(self):
        self.assertEqual(m.slot_number("476345167"),476345167)
        self.assertEqual(m.slot_number(476345167),476345167)
        for value in (None,True,-1,"-1","01"," 1","1.0",1.0,"١",2**63):
            self.assertIsNone(m.slot_number(value),value)
    def test_mixed_slot_receipt_deduplication(self):
        e={"name":"SweepPoolFeeEvent","payload":"abc","fields":{}}
        r={"signature":"1"*64,"slot":"476345167","receiptId":1,"report":{"events":[e],"truncated":False,"failedInvocation":False,"mixedOrderUnverified":False,"rejected":0}}
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2,"slot":476345167}])
        self.assertEqual(len(events),1);self.assertFalse(blocked)
        self.assertEqual(events[0]["slot"],476345167)
        self.assertEqual(c["archiveStringSlotsNormalized"],1)
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2,"slot":"476345168"}])
        self.assertFalse(events);self.assertEqual(len(blocked),2)
        self.assertTrue(all(type(z["slot"])==int for z in blocked))
    def test_real_archive_slot_shape_against_sqlite(self):
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE vault_history(receipt_id INTEGER PRIMARY KEY,pool TEXT,mint TEXT,quote TEXT,base_raw TEXT,quote_raw TEXT,slot INTEGER,received INTEGER)")
            db.execute("INSERT INTO vault_history VALUES(10,'pool','mint','quote','2000','1000',476345167,1234)")
            w={"status":"PINNED_POOL_COUNTER_CANDIDATE","pool":"pool","mint":"mint","quoteMint":"quote","rawBaseVault":"2000","rawQuoteVault":"1000",
               "protocolCounterRaw":"100","creatorCounterRaw":"90","slot":476345167,"receivedAtMs":1234,"sameRpcResponseContext":True,
               "poolLayout":{"schemaBlob":m.BLOB,"layout":"EXACT_PINNED_LENGTH","fields":{"protocol_fees":"100","creator_fees":"90","virtual_quote_reserves":"-20","coin_creator":"creator"}}}
            z={"receiptId":10,"slot":"476345167","witness":w}
            snap,status=m.snapshot(z,db)
            self.assertEqual(status,"MATCHED");self.assertEqual(snap["slot"],476345167)
            self.assertEqual(m.snapshot(z|{"slot":"476345168"},db),(None,"SLOT_PROVENANCE_MISMATCH"))
            db.execute("UPDATE vault_history SET quote_raw='1001'")
            self.assertEqual(m.snapshot(z,db),(None,"PROJECTED_VAULT_MISMATCH"))
            db.execute("DELETE FROM vault_history")
            self.assertEqual(m.snapshot(z,db),(None,"PROJECTED_VAULT_MISSING"))
if __name__=="__main__":unittest.main()
