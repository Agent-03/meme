#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("rust7cd-repair.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_budget_rounding(self):
        self.assertEqual(m.split(100,(100,100,100)),(97,(1,1,1),97))
        self.assertEqual(m.split(101,(100,100,100)),(98,(1,1,1),98))
        self.assertEqual(m.split(10,(100,100,100)),(9,(1,1,1),7))
        self.assertIsNone(m.split(1,(100,100,100)))
    def test_creator_exemption(self):
        f=dict(zip(m.RATES,("20","95","30")));f["coin_creator"]=m.d.ZERO
        self.assertEqual(m.rates(f,True),(20,95,0))
        self.assertEqual(m.rates(f),(20,95,30))
    def test_base(self):
        self.assertEqual(m.base((1000,1000,1000,1000),101),90)
        self.assertEqual(m.base((1000,1000,1000,1000),101,False),91)
        self.assertIsNone(m.base((1000,1000,1000,1000),1))
    def test_cashback_sign_and_zero_creator(self):
        f=dict(zip(m.RATES,("0","0","100")));f.update(coin_creator="creator",cashback="1")
        p,_=m.pred(f,(1000,1000,1000,1000),100,111,"sell")
        self.assertEqual(p["REPORTED_RATES:CORE"],89)
        self.assertEqual(p["REPORTED_RATES:EXCLUDE_CASHBACK_FROM_CHARGE"],90)
        self.assertEqual(p["REPORTED_RATES:LEGACY_MINUS_CASHBACK"],88)
if __name__=="__main__":unittest.main()
