#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("d3",Path(__file__).with_name("rust7d-exceptions.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class ExceptionTests(unittest.TestCase):
    def test_net_does_not_exceed_initial(self):
        self.assertEqual(m.candidate_net(101,[20,5,5]),98)
        self.assertEqual(m.candidate_net(10000,[0,0,0]),10000)
        self.assertIsNone(m.candidate_net(100,[None,0,0]))
    def test_transition(self):
        t=m.transition((1000,1000,100,50),(990,1011,90,61),10,11,"buy")
        self.assertTrue(all(t[k] for k in ("virtualBaseMatches","virtualQuoteMatches","realBaseMatches","realQuoteMatches")))
        self.assertFalse(m.transition((1000,1000,100,50),(990,1012,90,61),10,11,"buy")["virtualQuoteMatches"])
if __name__=="__main__":unittest.main()
