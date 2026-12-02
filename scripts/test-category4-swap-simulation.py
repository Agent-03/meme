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
    def test_candidate_filter_reason(self):
        import json
        row=("key",m.m.b58(bytes([1])*64),10,20,json.dumps({"fields":{"pool":"pool","ix_name":"buy_v2","protocol_fee_recipient":"external"}}),"mint","pool","buy","SOL")
        self.assertEqual(m.candidate(row,19)[1],"AFTER_CURSOR")
        self.assertEqual(m.candidate(row,20)[1],"NON_RETAINED_ROUTE")
    def test_selection_fallback_and_empty_group_diagnostics(self):
        import sqlite3
        from unittest.mock import patch
        db=sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE trade(key,mint,pair,side,receipt_id,price_kind,slot,chain_at,ordinal,quote_symbol);CREATE TABLE event(key,signature,body);")
        pool="pool";mint="mint";sig="sig"
        db.execute("INSERT INTO trade VALUES(?,?,?,?,?,?,?,?,?,?)",("k",mint,pool,"buy",1,"AMM_EXECUTION_PRICE",1,1,0,"SOL"))
        db.execute("INSERT INTO event VALUES(?,?,?)",("k",sig,"{}"))
        v={"pool":pool,"mint":mint,"quoteMint":m.m.SOL,"side":"buy","signature":sig}
        with patch.object(m,"candidate",return_value=(v,None)),patch.object(m.m,"canonical_pool",return_value=pool):
            rows,diag,groups=m.selections(db,[],1)
            self.assertEqual(len(rows),1);self.assertEqual(rows[0]["selectionSource"],"recent")
            self.assertEqual(diag["recent:selected"],1);self.assertEqual(sum(x["selected"] for x in groups),1)
        with patch.object(m,"candidate",return_value=(None,"NON_RETAINED_ROUTE")):
            rows,diag,groups=m.selections(db,[],1)
            self.assertEqual(rows,[]);self.assertEqual(diag["recent:NON_RETAINED_ROUTE"],1)
            self.assertEqual(sum(x["selected"] for x in groups),0)
        db.close()
if __name__=="__main__":unittest.main()
