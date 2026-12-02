import importlib.util
import unittest
from pathlib import Path
import base64
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
c=load("curve","category4-independent-curve.py")
n=load("network","category4-network-costs.py")
class Tests(unittest.TestCase):
    def test_curve_roundtrip_and_caps(self):
        st={"virtualBase":1000000000,"virtualQuote":100000000,"realBase":500000000,"realQuote":50000000,"protocol":0,"creator":0,"baseVault":500000000,"quoteVault":50000000,"userBase":0,"userQuote":10000000,"recipient":0}
        tiers=[{"market_cap_lamports_threshold":0,"fees":{"lp_fee_bps":0,"protocol_fee_bps":100,"creator_fee_bps":50}}]
        b=c.advance(st,1000000,True,1000000000,tiers,5000)
        s=c.advance(b["post"],1000000,False,1000000000,tiers,5000)
        self.assertEqual(s["post"]["baseVault"],st["baseVault"])
        self.assertEqual(s["post"]["userBase"],0)
        self.assertEqual(sum(s["post"][k]-st[k] for k in ("quoteVault","userQuote","recipient")),0)
        with self.assertRaises(ValueError):c.advance(st,st["realBase"],True,1000000000,tiers,5000)
    def test_unsigned_fee_message(self):
        payer=n.e.PAYER;recipient=n.m.b58(bytes([2])*32)
        encoded=n.wire(payer,recipient,100000,1000)
        self.assertEqual(base64.b64decode(encoded)[:65],bytes([1])+bytes(64))
        msg=n.e.message_for_fee(encoded,n.m.b58(bytes([3])*32))
        self.assertEqual(base64.b64decode(msg)[4+4*32:4+4*32+32],bytes([3])*32)
        self.assertEqual(n.priority(200001),10001)
if __name__=="__main__":unittest.main()
