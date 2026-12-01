#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("rust7cd-multihop-repair.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def fields(self,ix="multi_hop_swap"):
        return {"ix_name":ix,"coin_creator":"present","lp_fee_basis_points":"0","protocol_fee_basis_points":"93",
            "coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"0",
            "lp_fee":"0","protocol_fee":"251070","coin_creator_fee":"0","cashback":"0","user_quote_amount_in":"26996775"}
    def test_two_observed_witnesses(self):
        for x,y,rq,target in ((548807133195290,36817449027,19239139013,402123626027),
                              (548364836422360,36847145023,19268973096,401475962205)):
            f=self.fields();r=(x,y,x,rq);q=27247845
            old=m.h.model.calculate(f,r,target,q,"buy");new=m.calculate(f,r,target,q,"buy")
            self.assertEqual(old["gross"],26996774)
            self.assertEqual(new["gross"],26996775)
            self.assertEqual(new["prediction"],target)
            self.assertEqual(new["fees"],(0,251070,0,0))
            self.assertEqual(new["payment"],q)
    def test_direct_preserves_cap(self):
        for ix in ("buy_exact_quote_in","buy_exact_quote_in_v2"):
            f=self.fields(ix);r=(548807133195290,36817449027,548807133195290,19239139013)
            old=m.h.model.calculate(f,r,402123626027,27247845,"buy")
            self.assertEqual(m.calculate(f,r,402123626027,27247845,"buy"),old)
            self.assertEqual(old["gross"],26996774)
    def test_missing_fee_unavailable(self):
        f=self.fields();del f["cashback_fee_basis_points"]
        self.assertIsNone(m.calculate(f,(1000,1000,1000,1000),1,100,"buy"))
    def test_standard_buy_sell_unchanged(self):
        for side in ("buy","sell"):
            f=self.fields("buy" if side=="buy" else "sell");r=(1000,1000,1000,1000)
            self.assertEqual(m.calculate(f,r,10,10,side),m.h.model.calculate(f,r,10,10,side))
if __name__=="__main__":unittest.main()
