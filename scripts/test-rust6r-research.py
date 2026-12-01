#!/usr/bin/env python3
"""Deterministic control fixtures; no simulated market research."""
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("research",Path(__file__).with_name("rust6r-research.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def trade(n,mark,received=None,wallet="creator",side="sell",pair="p"):
    return {"key":str(n),"receipt_id":n,"chain_at":n*1000,"received":n*1000 if received is None else received,
        "pair":pair,"quote_symbol":"SOL","price_kind":"CURVE_RESERVE_MARK","price_quote":mark,
        "quote_raw":"1000000000","wallet":wallet,"side":side,"usd":10.0}
class ResearchTests(unittest.TestCase):
    def test_no_cross_series_drawdown(self):
        self.assertIsNone(m.drawdown([trade(1,100),trade(2,1,pair="q")]))
    def test_landmark_excludes_late_received_trade(self):
        rows=[trade(1,100),trade(3,80,received=10000),trade(7,10)]
        a=m.landmarks(rows,{"received":1000,"chain_at":1000},"creator",1000000)[0]
        self.assertEqual(a["cutoffMs"],6000);self.assertEqual(a["features"]["trades"],1)
        self.assertEqual(a["seriesOutcomes"][0]["anchorEvent"],"1")
        self.assertEqual(a["seriesOutcomes"][0]["outcome"],"COLLAPSE_OBSERVED")
    def test_missing_followup_is_censored(self):
        a=m.landmarks([trade(1,100)],{"received":1000,"chain_at":1000},"creator",1000000)[0]
        self.assertEqual(a["seriesOutcomes"][0]["outcome"],"CENSORED")
    def test_recovery_and_exact_wallet(self):
        rows=[trade(1,100,side="buy"),trade(2,10),trade(3,55,wallet="other")]
        d=m.drawdown(rows);self.assertAlmostEqual(d["drop"],.9)
        self.assertTrue(m.recovery(rows,d,1000000)["recoveredHalfPeakObserved"])
        c=m.capital(rows,"creator")
        self.assertEqual(c["creatorSells"],1);self.assertEqual(c["creatorRawByQuote"]["SOL"]["netSellRaw"],"0")
        self.assertEqual(c["sellWalletHhi"],.5)
if __name__=="__main__":unittest.main()
