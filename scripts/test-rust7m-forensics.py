#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
import struct
spec=importlib.util.spec_from_file_location("forensics",Path(__file__).with_name("rust7m-forensics.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_trade_layout(self):
        n=lambda x:struct.pack("<Q",x)
        pk=bytes(32)
        b=m.TRADE+pk+n(9)+n(10)+b"\1"+pk+n(123)+b"".join(n(x) for x in (11,12,13,14))+pk+n(0)+n(0)+pk+n(0)+n(0)+b"\0"+n(0)*4+struct.pack("<I",3)+b"buy"+b"\1"+n(0)*4+struct.pack("<I",0)+pk+b"".join(n(x) for x in (9,11,13,0,0))+n(0)*3
        f=m.decode_trade(b)
        self.assertEqual(f["virtual_quote_reserves"],"11")
        self.assertEqual(f["token_amount"],"10")
        self.assertTrue(f["mayhem_mode"])
        with self.assertRaises(ValueError):m.decode_trade(b+b"\0")
    def test_balance_absence(self):
        t={"transaction":{"message":{"accountKeys":[{"pubkey":"a"}]}},"meta":{"preBalances":[10],"postBalances":[12],
             "preTokenBalances":[],"postTokenBalances":[{"accountIndex":0,"mint":"x","uiTokenAmount":{"amount":"1"}}]}}
        b=m.accounts(t)["a"]
        self.assertEqual(b["lamportDeltaRaw"],"2")
        self.assertIsNone(b["tokenBalance"]["deltaRaw"])
if __name__=="__main__":unittest.main()
