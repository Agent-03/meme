#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("d2",Path(__file__).with_name("rust7d-amounts.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class AmountTests(unittest.TestCase):
    def test_budget_rounding(self):
        self.assertEqual(m.exact_budget(1000,1000,101,[20,5,5]),(100,[1,1,1],98,88))
        self.assertIsNone(m.exact_budget(1000,1000,101,[20,None,5]))
        self.assertIsNone(m.base_from_net(1000,1000,1))
    def test_curve_exact_input(self):
        f={"virtual_token_reserves":"910","virtual_quote_reserves":"1100","real_token_reserves":"910",
           "real_quote_reserves":"1100","ix_name":"buy_exact_sol_in"}
        r,_=m.trade_models(f,m.a.CURVE,"buy",90,100)
        self.assertEqual(r["DOCUMENTED_NET_MINUS_ONE_TO_BASE"],"EXACT")
if __name__=="__main__":unittest.main()
