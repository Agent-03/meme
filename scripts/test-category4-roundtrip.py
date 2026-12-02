import importlib.util
import unittest
from pathlib import Path
import base64
spec=importlib.util.spec_from_file_location("roundtrip",Path(__file__).with_name("category4-roundtrip.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def setUp(self):
        self.st={"base":1000000,"quote":1000000,"protocol":0,"creator":0,"offset":0,"userBase":0,"userQuote":100000,"recipient":0}
        self.tiers=[{"market_cap_lamports_threshold":0,"fees":{"lp_fee_bps":20,"protocol_fee_bps":5,"creator_fee_bps":55}}]
        self.creator=m.m.b58(bytes([9])*32)
    def test_roundtrip_conservation_and_floor(self):
        b=m.advance(self.st,10000,True,1000000,self.tiers,self.creator,5000)
        c=m.advance(b["post"],10000,False,1000000,self.tiers,self.creator,5000)
        self.assertEqual(b["prediction"]["buybackRaw"],b["prediction"]["fees"][1]//2)
        f=c["post"];self.assertEqual(f["base"],self.st["base"]);self.assertEqual(f["userBase"],0)
        self.assertEqual(f["quote"]+f["userQuote"]+f["recipient"],1100000)
        self.assertEqual(f["offset"],-f["protocol"]-f["creator"]);self.assertLess(f["userQuote"],100000)
    def test_bounds(self):
        with self.assertRaises(ValueError):m.advance(self.st,1,False,1000000,self.tiers,self.creator,5000)
        with self.assertRaises(ValueError):m.advance(self.st,10000,True,1000000,self.tiers,self.creator,10001)
    def test_two_unsigned_instructions(self):
        roles=m.s.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)};k["program"]=m.m.AMM
        t={"instruction":"buy_v2","roles":k}
        b=m.advance(self.st,10000,True,1000000,self.tiers,self.creator,5000)
        c=m.advance(b["post"],10000,False,1000000,self.tiers,self.creator,5000)
        raw=base64.b64decode(m.wire(t,[b,c]))
        self.assertEqual(raw[:65],bytes([1])+bytes(64))
        self.assertEqual(raw[65+4+32*17:65+4+32*17+32],bytes(32))
        self.assertEqual(raw[65+4+32*17+32],2)
        self.assertEqual(raw[-16:-8],(10000).to_bytes(8,"little"))
        self.assertEqual(raw[-8:],c["prediction"]["payment"].to_bytes(8,"little"))
    def test_reject_incomplete_log_scope(self):
        self.assertIsNone(m.events({},{"logs":[]}))
        self.assertIsNone(m.events({},{"logs":["Program "+m.m.AMM+" invoke [1]"]}))
if __name__=="__main__":unittest.main()
