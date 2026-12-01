#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("mayhem",Path(__file__).with_name("rust7m-reserves.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class MayhemTests(unittest.TestCase):
    def test_buy_residual(self):
        self.assertEqual(m.residual((1000,1000,100,50),(990,1015,90,61),10,11,"buy"),(0,4,0,0))
    def test_sell_residual(self):
        self.assertEqual(m.residual((1000,1000,100,50),(1010,990,110,41),10,9,"sell"),(0,-1,0,0))
    def test_zero_fields(self):
        self.assertTrue(m.zero_fee(dict.fromkeys(("fee_basis_points","creator_fee_basis_points","fee","creator_fee"),"0")))
        self.assertFalse(m.zero_fee({"fee_basis_points":"0","creator_fee_basis_points":"0","fee":"0"}))
    def test_residual_not_match_rate(self):
        self.assertEqual(m.abs_stats([0,0,-50])["maxRaw"],"50")
        self.assertEqual(m.abs_stats([0,0,-50])["withinOneRawUnit"],2)
        self.assertEqual(m.classify_adjustment(0,1000,"buy"),"NO_RESIDUAL")
        self.assertIn("95BPS_CEIL_PLUS",m.classify_adjustment(95,10000,"buy"))
if __name__=="__main__":unittest.main()
