#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("coverage",Path(__file__).with_name("rust6r-coverage.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class CoverageTests(unittest.TestCase):
    def test_reason_precedence(self):
        self.assertEqual(m.classify(100,99,1,[1]),"FOLLOWUP_BEYOND_OBSERVED_MARKET_WATERMARK")
        self.assertEqual(m.classify(100,100,1,[1]),"NONCANONICAL_OR_PENDING_NATIVE_EVIDENCE")
        self.assertEqual(m.classify(100,100,1,[]),"OTHER_CANONICAL_SERIES_OBSERVED")
        self.assertEqual(m.classify(100,100,0,[]),"NO_MATCHED_FOLLOWUP_EVIDENCE")
if __name__=="__main__":unittest.main()
