#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
def load(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
m=load("rust7ef-sizing");a=load("rust7ef-audit")
class SizingTests(unittest.TestCase):
    def test_integer_budget(self):
        r=(1000,1000,100,50);rates=(20,5,5)
        self.assertEqual(m.max_base(r,14,rates),10)
        self.assertEqual(m.buy_cost(r,10,rates),(11,14))
        self.assertEqual(a.expected_buy(r,11,rates),(12,15))
        self.assertEqual(m.sell(r,10,rates),(9,6))
    def test_exits_and_zero_budget(self):
        self.assertIsNone(m.sell((1000,1000,100,1),10,(0,0)))
        self.assertEqual(m.max_base((1000,1000,100,50),0,(0,0)),0)
    def test_maximality(self):
        for budget in range(100):
            r=(1000,1000,100,50);rates=(95,30)
            b=m.max_base(r,budget,rates)
            nxt=a.expected_buy(r,b+1,rates)
            self.assertTrue(nxt is None or nxt[1]>budget)
            if b:self.assertLessEqual(a.expected_buy(r,b,rates)[1],budget)
if __name__=="__main__":unittest.main()
