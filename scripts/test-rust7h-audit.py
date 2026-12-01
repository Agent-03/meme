#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("migration",Path(__file__).with_name("rust7h-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_pda(self):
        self.assertEqual(m.decode(m.encode(bytes(range(32)))),bytes(range(32)))
        self.assertEqual(m.pool(m.SOL,m.ZERO),m.pool(m.SOL,m.SOL))
        self.assertNotEqual(m.pool(m.SOL,m.ZERO),m.pool(m.SOL,m.USDC))
        self.assertTrue(m.off_curve(m.decode(m.curve(m.SOL))))
    def test_horizon(self):
        e={"slot":10,"receiptId":10,"chainAtMs":1000,"receivedAtMs":1001}
        def o(slot,at,q):
            return {"eventKey":str(slot),"slot":slot,"receiptId":slot,"chainAtMs":at,"receivedAtMs":at+1,"reserves":{"effectiveBaseRaw":"100","effectiveQuoteRaw":str(q),"realBaseRaw":"100","quoteBoundRaw":str(q)}}
        rows=[o(11,2000,100),o(12,16000,70)]
        self.assertEqual(m.horizon(rows,e,16000,100,15000)["quoteRetentionBps"],"7000")
        self.assertEqual(m.horizon(rows,e,61000,100,60000)["outcome"],"CENSORED_NO_NEAR_ENDPOINT")
        self.assertEqual(m.horizon(rows,e,15000,100,15000)["outcome"],"HORIZON_NOT_ELAPSED")
        self.assertFalse(m.link(e,o(10,2000,100)))
    def test_exact_vs_float(self):
        self.assertTrue(m.equal({"a":1.0},{"a":1.000000000001}))
        self.assertFalse(m.equal("1","2"))
        self.assertFalse(m.equal(True,1))
if __name__=="__main__":unittest.main()
