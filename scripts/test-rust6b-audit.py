#!/usr/bin/env python3
"""Deterministic calculation fixtures, not simulated market research."""
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust6b-audit.py"))
audit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
def row(at,wallet="w",side="buy",usd=5.0,mark=1.0,kind="CURVE_RESERVE_MARK"):
    return dict(chain_at=at,wallet=wallet,side=side,quote_symbol="SOL",pair="p",price_kind=kind,price_quote=mark,usd=usd,quote_raw="3",base_raw="2")
class ActivityAudit(unittest.TestCase):
    def test_disjoint_windows(self):
        w=audit.reference([row(0),row(1000),row(1001),row(2000,"b","sell",2.0,2.0)],2000,1000)
        self.assertEqual((w["trades"],w["priorTrades"],w["returningWallets"]),(2,1,1))
        self.assertEqual(w["volumeRatio"],1.4)
        self.assertEqual(w["netUsd"],3)
        self.assertEqual(w["price"]["changePct"],100)
    def test_missing_pricing(self):
        w=audit.reference([row(2000,usd=None)],2000,1000)
        self.assertIsNone(w["volumeUsd"])
        self.assertIsNone(w["tradeRateRatio"])
        self.assertIsNone(w["walletRetention"])
        self.assertEqual(w["unpricedTrades"],1)
    def test_empty_and_mixed_series(self):
        w=audit.reference([],2000,1000)
        self.assertEqual(w["volumeUsd"],0)
        self.assertIsNone(w["price"]["changePct"])
        w=audit.reference([row(1001),row(2000,kind="AMM_EXECUTION_PRICE")],2000,1000)
        self.assertFalse(w["price"]["seriesComparable"])
        self.assertIsNone(w["price"]["logReturnStddev"])
    def test_quantiles(self):
        self.assertIsNone(audit.quantiles([])["median"])
        self.assertEqual(audit.quantiles([0,1,2,3])["median"],1)
if __name__=="__main__":
    unittest.main()
