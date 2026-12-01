#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7cd-accounting.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_default_buy(self):
        v={"gross":1777777775,"fees":(3555556,888889,13333334,0),"payment":1795555554}
        self.assertEqual(m.routing({"protocol_fee_recipient":m.ZERO,"buyback_fee":"444444"},v,"buy","buy_v2"),1795111110)
    def test_default_sell(self):
        v={"gross":7302896,"fees":(14606,3652,54772,0),"payment":7229866}
        self.assertEqual(m.routing({"protocol_fee_recipient":m.ZERO,"buyback_fee":"1826"},v,"sell","sell_v2"),7231692)
    def test_external_sell(self):
        v={"gross":219214293,"fees":(438429,109608,2082536,0),"payment":216583720}
        self.assertEqual(m.routing({"protocol_fee_recipient":"present","buyback_fee":"54804"},v,"sell","sell"),218775864)
    def test_unknown_default_route(self):
        v={"gross":100,"fees":(1,1,1,1),"payment":104}
        self.assertIsNone(m.routing({"protocol_fee_recipient":m.ZERO,"buyback_fee":"0"},v,"buy","buy_v2"))
if __name__=="__main__":unittest.main()
