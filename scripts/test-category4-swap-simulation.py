import importlib.util
import unittest
import base64
from pathlib import Path
spec=importlib.util.spec_from_file_location("swap",Path(__file__).with_name("category4-swap-simulation.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_buy_sell_math(self):
        t=[{"market_cap_lamports_threshold":0,"fees":dict(zip(m.g.RATE_KEYS,[20,5,5]))}]
        b=m.economics(1000000,1000000,0,1000000,t,1000,True,m.ZERO)
        self.assertEqual((b["gross"],b["fees"],b["payment"]),(1002,[3,1,0],1006))
        s=m.economics(1000000,1000000,0,1000000,t,1000,False,m.ZERO)
        self.assertEqual((s["gross"],s["fees"],s["payment"]),(999,[2,1,0],996))
        self.assertIsNone(m.economics(1000,1000,0,1000,t,1000,True,m.ZERO))
    def test_issuer_screen(self):
        v={"ownerProgram":m.m.LEGACY,"delegatePresent":False,"closeAuthorityPresent":False,"nativeReservePresent":False,"extensions":[]}
        mint={"ownerProgram":m.m.LEGACY,"mintAuthorityPresent":True,"freezeAuthorityPresent":True,"extensions":[]}
        self.assertFalse(m.account_screen(v,mint,False,False));self.assertTrue(m.account_screen(v,mint,False,True))
        v["extensions"]=[{"type":1,"bytes":100}]
        self.assertFalse(m.account_screen(v,mint,False,True))
    def test_zero_signature_wire(self):
        roles=m.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)}
        k["program"]=m.m.AMM
        b=base64.b64decode(m.wire({"instruction":"buy_v2","roles":k},100,200))
        self.assertEqual(b[:65],bytes([1])+bytes(64));self.assertEqual(b[-16:],(100).to_bytes(8,"little")+(200).to_bytes(8,"little"))
    def test_log_scope_rejects_unbalanced_or_missing(self):
        self.assertIsNone(m.event_from_logs(["Program "+m.m.AMM+" invoke [1]"]))
        self.assertIsNone(m.event_from_logs(["Program "+m.m.AMM+" success"]))
        self.assertIsNone(m.event_from_logs([]))
if __name__=="__main__":unittest.main()
