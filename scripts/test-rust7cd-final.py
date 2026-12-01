#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("model",Path(__file__).with_name("rust7cd-final.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_real_exact_input_witness(self):
        f={"ix_name":"buy_exact_quote_in","coin_creator":"present","lp_fee_basis_points":"2","protocol_fee_basis_points":"93","coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"30"}
        r=(904275069780158,19573108196,904275069780158,19573108196)
        z=m.calculate(f,r,25747045324118,580800000,"buy")
        self.assertEqual(z["prediction"],25747045324118)
        self.assertEqual(z["fees"],(114726,5334756,0,1720889))
        self.assertEqual(z["payment"],580800000)
    def test_real_standard_buy_witness(self):
        f={"ix_name":"buy","coin_creator":"present","lp_fee_basis_points":"2","protocol_fee_basis_points":"93","coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"30","user_quote_amount_in":"800000002"}
        z=m.calculate(f,(430873224371308,44517712297,430873224371308,44517712297),7513999195214,790123457,"buy")
        self.assertEqual(z["payment"],800000002)
        self.assertEqual(z["fees"],(158025,7348149,0,2370371))
    def test_creator_exemption(self):
        f={"ix_name":"buy_exact_quote_in_v2","coin_creator":m.d.ZERO,"lp_fee_basis_points":"20","protocol_fee_basis_points":"5","coin_creator_fee_basis_points":"95","cashback_fee_basis_points":"0"}
        z=m.calculate(f,(132941062832649,147849532592,132941062832649,130265027022),119566229045,133427242,"buy")
        self.assertEqual(z["prediction"],119566229045)
        self.assertEqual(z["fees"],(266190,66548,0,0))
    def test_sell_and_unknown(self):
        f={"coin_creator":"present","lp_fee_basis_points":"0","protocol_fee_basis_points":"100","coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"100","user_quote_amount_out":"98"}
        z=m.calculate(f,(900,1000,900,1000),100,100,"sell")
        self.assertEqual(z["payment"],98)
        del f["cashback_fee_basis_points"]
        self.assertIsNone(m.calculate(f,(900,1000,900,1000),100,100,"sell"))
if __name__=="__main__":unittest.main()
