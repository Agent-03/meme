import importlib.util
from pathlib import Path
import sqlite3
import unittest
spec=importlib.util.spec_from_file_location("gaps",Path(__file__).with_name("rust7i-gap-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_lp_amount_signs(self):
        self.assertEqual(m.amounts({"name":"DepositEvent","fields":{"base_amount_in":"10","quote_amount_in":"20"}}),[10,20])
        self.assertEqual(m.amounts({"name":"WithdrawEvent","fields":{"base_amount_out":"10","quote_amount_out":"20"}}),[-10,-20])
    def test_swap_quote_not_inferred(self):
        self.assertEqual(m.amounts({"name":"BuyEvent","fields":{"base_amount_out":"10"}}),[-10,None])
    def test_occurrence_key_and_projection_cutoff(self):
        k=m.projection_key("sig",10,"abcd",1)
        self.assertNotEqual(k,m.projection_key("sig",10,"abcd",2))
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE event(key TEXT,receipt_id INTEGER,state TEXT)")
            z={"source":"MARKET","key":k}
            self.assertEqual(m.classify(z,db),"NOT_PROJECTED")
            db.execute("INSERT INTO event VALUES(?,?,'TRADE')",(k,m.m.THROUGH+1))
            self.assertEqual(m.classify(z,db),"PROJECTED_AFTER_CUTOFF")
            db.execute("UPDATE event SET receipt_id=?",(m.m.THROUGH,))
            self.assertEqual(m.classify(z,db),"PROJECTED_AT_CUTOFF:TRADE")
if __name__=="__main__":unittest.main()
