#!/usr/bin/env python3
"""Deterministic logic fixtures, not market research."""
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("shadow",Path(__file__).with_name("rust6c-shadow.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def row(n,mark,pair="p"):
    return {"key":str(n),"receipt_id":n,"chain_at":n*1000,"pair":pair,"quote_symbol":"SOL","price_kind":"CURVE_RESERVE_MARK","price_quote":mark,
            "quote_reserve":10,"usd":100.,"quote_raw":"1000000000","wallet":"w","side":"buy"}
def token(at):
    return {"mint":"m","identitySource":"NATIVE_CREATE_EVENT","launchAtMs":at-7200000,"lastTradeAtMs":at-7200000,
            "silenceMs":7200000,"risk":"RISK_UNVERIFIED","riskFlags":[],"features":m.features([],at)}
def health(at):
    return {"ready":True,"capacityEvictions":0,"projectionLag":0,"projectionSampleAtMs":at,"uptimeSeconds":8000,
            "lastGapAtMs":None,"lastMarketAtMs":at,"sampledAtMs":at,"gaps":0}
class ShadowTests(unittest.TestCase):
    def test_collapse_not_cross_market(self):
        self.assertIsNone(m.peak_drawdown([row(1,100),row(2,1,"other")]))
        w=m.peak_drawdown([row(1,100),row(2,1)])
        self.assertAlmostEqual(w["drop"],.99);self.assertEqual(w["troughReceipt"],2)
    def test_dual_vault_order(self):
        a={"pool":"p","quote":"q","base_raw":"100","quote_raw":"100","slot":1,"received":1000,"receipt_id":1}
        b={**a,"slot":2,"received":2000,"receipt_id":2,"base_raw":"20","quote_raw":"25"}
        self.assertAlmostEqual(m.reserve_evidence([], [a,b])[1]["jointDrop"],.75)
        self.assertIsNone(m.reserve_evidence([], [b,a])[1])
    def test_fdv_and_censoring(self):
        entries=m.milestone_research([row(1,.0001),row(2,.00016),row(3,.00001)],"1000000000000",0)
        found=next(x for x in entries if x["thresholdUsd"]==15000)
        self.assertFalse(found["leftCensored"])
        self.assertTrue(found["outcomes"]["300000"]["observedCollapse"])
        self.assertTrue(next(x for x in entries if x["thresholdUsd"]==5000)["leftCensored"])
    def test_demotion_and_reactivation(self):
        at=10000000;t=token(at);d=None
        for i in range(3):
            tm=at+i*30000;d=m.decide(t,{},health(tm),tm,set(),d)
            self.assertEqual(d["priority"],"P2" if i<2 else "P4")
        t["features"]["trades5m"]=1
        t["lastTradeAtMs"]=at+90000
        d=m.decide(t,{},health(at+90000),at+90000,set(),d)
        self.assertTrue(d["reactivationObserved"]);self.assertEqual(d["priority"],"P2")
        self.assertFalse(d["retirementAuthorized"])
    def test_early_launch_and_creator_witness(self):
        rows=[row(1,100),{**row(2,1),"side":"sell"}]
        e=m.launch_episode(rows,1000,61000,3600000,m.peak_drawdown(rows))
        self.assertTrue(e["firstMinuteSevereCollapseObserved"])
        self.assertTrue(e["firstMinuteWindowElapsed"])
        c=m.creator_evidence(rows,"w",1000,61000)
        self.assertEqual(c["creatorSellsFirstMinuteObserved"],1)
        self.assertEqual(c["creatorFirstSellReceipt"],2)
        self.assertIsNone(m.creator_evidence(rows,None,1000,61000)["creatorSellObservations"])
    def test_uncertain_and_protected(self):
        at=10000000;t=token(at);h=health(at);h["gaps"]=1
        self.assertEqual(m.decide(t,{},h,at,set(),None)["priority"],"P2")
        self.assertEqual(m.decide(t,{},h,at,{"m"},None)["priority"],"P0")
    def test_sticky_review(self):
        at=10000000;t=token(at);t["risk"]="CORROBORATED_RISK_REVIEW"
        d=m.decide(t,{},health(at),at,set(),None)
        t["risk"]="RISK_UNVERIFIED"
        d=m.decide(t,{},health(at+30000),at+30000,set(),d)
        self.assertTrue(d["reviewHold"]);self.assertEqual(d["proposedLifecycle"],"QUARANTINE_REVIEW")
        self.assertFalse(d["resourceChangeApplied"])
if __name__=="__main__":unittest.main()
