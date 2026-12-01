#!/usr/bin/env python3
"""Independent arithmetic control fixtures, not simulated market results."""
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("r7",Path(__file__).with_name("rust7a-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class LiquidityTests(unittest.TestCase):
    def test_real_caps(self):
        r=(1000,1000,100,50)
        self.assertEqual(m.gross(r,10,"buy"),11)
        self.assertEqual(m.gross(r,10,"sell"),9)
        self.assertIsNone(m.gross(r,101,"buy"))
        self.assertIsNone(m.gross(r,100,"sell"))
    def test_signed_offset(self):
        f={"pool_base_token_reserves":"1000","pool_quote_token_reserves":"500","virtual_quote_reserves":"-100"}
        self.assertEqual(m.state(f,m.AMM,"buy",1,1)[0],(1000,400,1000,500))
        f["virtual_quote_reserves"]="-501"
        self.assertIsNone(m.state(f,m.AMM,"buy",1,1))
    def test_overflow(self):
        self.assertIsNone(m.gross((m.MAX,m.MAX,m.MAX,m.MAX),1,"buy"))
        self.assertIsNone(m.gross((m.MAX,m.MAX,m.MAX,m.MAX),1,"sell"))
    def test_curve_hypothesis(self):
        f=dict(zip(("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves"),("990","1011","90","61")))
        r=m.state(f,m.CURVE,"buy",10,11)
        self.assertEqual(r[0],(1000,1000,100,50))
        self.assertEqual(m.model(r[0],10,11,"buy")["classification"],"EXACT_GROSS_MATCH")
if __name__=="__main__":unittest.main()
