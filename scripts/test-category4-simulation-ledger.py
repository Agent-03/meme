import importlib.util
import unittest
from pathlib import Path
import base64
spec=importlib.util.spec_from_file_location("b5",Path(__file__).with_name("category4-simulation-ledger.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_message_setup_and_zero_signature(self):
        roles=m.s.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)}
        k["program"]=m.m.AMM;k["system_program"]=m.s.SYSTEM;k["quote_token_program"]=m.m.LEGACY
        t={"instruction":"buy_v2","roles":k}
        p={"baseAmount":1000,"payment":100}
        pl={"steps":[{"side":"buy","prediction":p},{"side":"sell","prediction":p}]}
        setup=[{"program":m.s.ATA_PROGRAM,"accounts":[k["user"],k["user_base_token_account"],k["user"],k["base_mint"],m.s.SYSTEM,k["base_token_program"]],"data":"01","kind":"createATA"}]
        encoded,ix=m.message(t,setup,pl)
        raw=base64.b64decode(encoded);self.assertEqual(raw[:65],bytes([1])+bytes(64))
        self.assertEqual(raw[68],18);self.assertEqual(raw[69+18*32:69+18*32+32],bytes(32))
        self.assertEqual(raw[69+18*32+32],3);self.assertEqual([x["kind"] for x in ix],["createATA","buy_v2","sell_v2"])
    def test_scope_setup_then_swaps(self):
        roots=[m.s.SYSTEM,m.m.AMM,m.m.AMM]
        logs=[x for p in roots for x in ("Program "+p+" invoke [1]","Program "+p+" success")]
        groups=[{"index":i,"instructions":[]} for i in (1,2)]
        v={"logs":logs,"innerInstructions":groups}
        ret=m.swap_only(v,[{"program":p} for p in roots],list(range(12)))
        self.assertEqual(ret["logs"],logs[2:]);self.assertEqual([x["index"] for x in ret["innerInstructions"]],[0,1]);self.assertEqual(ret["accounts"],list(range(10)))
        self.assertIsNone(m.swap_only(v|{"logs":logs[:-1]},[{"program":p} for p in roots],list(range(12))))
    def test_lamport_bounds(self):
        self.assertEqual(m.lamports(None),0)
        self.assertEqual(m.lamports({"lamports":5000}),5000)
        with self.assertRaises(ValueError):m.lamports({"lamports":-1})
        with self.assertRaises(ValueError):m.lamports({"lamports":True})
if __name__=="__main__":unittest.main()
