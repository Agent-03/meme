#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("fees",Path(__file__).with_name("rust7d-reconcile.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class FeeTests(unittest.TestCase):
    def test_observed_buyback_not_double_counted(self):
        f={"lp_fee":"109443","protocol_fee":"27361","coin_creator_fee":"27361","buyback_fee":"13680",
            "lp_fee_basis_points":"20","protocol_fee_basis_points":"5","coin_creator_fee_basis_points":"5","user_quote_amount_in":"54885173"}
        r=m.fee_observations(f,m.a.AMM,"buy",54721008)
        self.assertEqual(r["USER_QUOTE_VS_GROSS_PLUS_SIGNED_CORE_FEES"],"EXACT")
        self.assertEqual(r["BUYBACK_WITHIN_PROTOCOL_FEE"],"WITHIN")
        self.assertEqual(m.retained_fee(f),41042)
    def test_sell_and_missing_fields(self):
        f={"lp_fee":"2","protocol_fee":"3","coin_creator_fee":"4","user_quote_amount_out":"91"}
        self.assertEqual(m.fee_observations(f,m.a.AMM,"sell",100)["USER_QUOTE_VS_GROSS_PLUS_SIGNED_CORE_FEES"],"EXACT")
        self.assertEqual(m.fee_observations({},m.a.AMM,"sell",100)["USER_QUOTE_VS_GROSS_PLUS_SIGNED_CORE_FEES"],"UNAVAILABLE")
    def test_inverse_distinct_target(self):
        r=m.candidates((1000,1000,1000,1000),10,11,"buy")
        self.assertEqual(r["BASELINE"],11)
        self.assertEqual(r["INVERSE_BASE_FROM_OBSERVED_GROSS"],10)
if __name__=="__main__":unittest.main()
