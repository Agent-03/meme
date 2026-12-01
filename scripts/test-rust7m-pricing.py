#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("pricing",Path(__file__).with_name("rust7m-pricing.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_unique_price_interval(self):
        self.assertEqual(m.price_interval(994200559433173,1526926706466),(1518071385782,1518071385782))
    def test_interval_bounds(self):
        self.assertEqual(m.price_interval(2000000000000000,1),(2,3))
        with self.assertRaises(ValueError):m.price_interval(1,1)
    def test_observed_missing_prior(self):
        self.assertEqual(m.price_interval(1039578385897846,8195768815),(8520144116,8520144116))
if __name__=="__main__":unittest.main()
