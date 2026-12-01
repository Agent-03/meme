#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7g-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def trade(i,q,y,wallet,side):
    return {"key":str(i),"slot":i,"chain":i*1000,"received":i*1000+1,"receipt":i,"reserve":(1000,y,100,q),
            "wallet":wallet,"side":side,"amount":"3","kind":m.a.CURVE,
            "f":{"user":wallet,"mayhem_mode":True,"fee":"0","creator_fee":"0","fee_basis_points":"0","creator_fee_basis_points":"0"}}
class Tests(unittest.TestCase):
    def test_windows(self):
        rows=[trade(1,100,1000,"a","buy"),trade(3,80,1200,"b","sell"),trade(5,40,1400,"c","sell")]
        w=m.window(rows,5000,5000)
        self.assertEqual(w["changes"]["quoteBoundDeltaRaw"],"-60")
        self.assertEqual(w["changes"]["acceleration"]["accelerationRawPerSecondSquared"],"-5")
        self.assertTrue(w["changes"]["markRisesWhileQuoteBoundFalls"])
        self.assertIsNone(m.window(rows,5000,1000)["changes"])
        self.assertEqual(m.cap((1000,1000,100,50)),(53,50))
    def test_followup(self):
        rows=[trade(1,100,1000,"a","buy"),trade(2,80,900,"a","sell"),trade(3,90,1000,m.AUTHORITY,"buy"),
              trade(33,100,1000,"b","buy"),trade(63,120,1000,"c","buy")]
        self.assertEqual(m.episodes(rows,63000,None)[0]["outcome"],"SUSTAINED_OBSERVED_RECOVERY")
        self.assertEqual(m.episodes(rows[:4],33000,None)[0]["outcome"],"CENSORED_OR_AMBIGUOUS")
        rows[-1]["reserve"]=(1000,1000,100,80)
        self.assertEqual(m.episodes(rows,63000,None)[0]["outcome"],"TEMPORARY_OBSERVED_RECOVERY")
    def test_missing_and_order(self):
        rows=[trade(1,100,1000,"a","buy"),trade(2,90,900,"b","sell")]
        rows[-1]["reserve"]=None
        self.assertIsNone(m.window(rows,2000,5000)["changes"])
        rows[-1]["reserve"]=(1000,900,100,90);rows[-1]["slot"]=1
        self.assertIsNone(m.window(rows,2000,5000)["changes"])
        self.assertEqual(m.window([],2000,5000)["observations"],0)
if __name__=="__main__":unittest.main()
