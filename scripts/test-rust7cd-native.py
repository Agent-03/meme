#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("native",Path(__file__).with_name("rust7cd-native.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_scope(self):
        p={"outer":0,"height":2,"ix":{"programId":m.AMM},"name":"buy_exact_quote_in"}
        t={"outer":0,"height":3,"ix":{},"name":None}
        e={"outer":0,"height":3,"ix":{"programId":m.AMM},"name":None}
        self.assertEqual(m.scope([p,t,e],e),(p,[t,e]))
        t["height"]=None
        self.assertIsNone(m.scope([p,t,e],e))
    def test_nominal_transfers(self):
        rows=[{"outer":0,"index":1,"ix":{"programId":next(iter(m.TOKEN_PROGRAMS)),"parsed":{"type":"transferChecked","info":{"source":"a","destination":"b","tokenAmount":{"amount":"100"}}}}}]
        self.assertEqual(m.transfers(rows,"a")["nominalNetDebitRaw"],"100")
        self.assertEqual(m.transfers(rows,"b")["nominalNetDebitRaw"],"-100")
        self.assertFalse(m.transfers(rows,"b")["spendableBalanceVerified"])
if __name__=="__main__":unittest.main()
