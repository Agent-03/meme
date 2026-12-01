#!/usr/bin/env python3
"""Deterministic control fixtures; no simulated market research."""
import importlib.util
from pathlib import Path
import unittest
import json
import sqlite3
import tempfile
spec=importlib.util.spec_from_file_location("research",Path(__file__).with_name("rust6r-research.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def trade(n,mark,received=None,wallet="creator",side="sell",pair="p"):
    return {"key":str(n),"receipt_id":n,"chain_at":n*1000,"received":n*1000 if received is None else received,
        "pair":pair,"quote_symbol":"SOL","price_kind":"CURVE_RESERVE_MARK","price_quote":mark,
        "quote_raw":"1000000000","wallet":wallet,"side":side,"usd":10.0}
class ResearchTests(unittest.TestCase):
    def test_liquidity_opaque_tail_validation(self):
        with sqlite3.connect(":memory:") as db, tempfile.TemporaryDirectory() as temp:
            db.row_factory=sqlite3.Row
            db.execute("ATTACH DATABASE ':memory:' AS live")
            db.executescript("CREATE TABLE live.location(id INTEGER,sha256 TEXT);INSERT INTO live.location VALUES(1,'hash');CREATE TABLE pool(address TEXT,mint TEXT,quote TEXT);CREATE TABLE token(mint TEXT,creator TEXT);")
            key="1"*32
            db.execute("INSERT INTO pool VALUES(?,?,?)",(key,"mint","quote"))
            for disc,kind in (("1609851aa02c47c0","WITHDRAW"),("78f83d531f8e6b90","DEPOSIT")):
                payload=bytes.fromhex(disc)+bytes(248)+bytes.fromhex("0102030405060708")
                e={"kind":kind,"schemaBlob":m.PROGRAM_BLOB,"payloadHex":payload.hex(),
                   "layout":"OBSERVED_OPAQUE_TAIL_8","opaqueTailHex":payload[256:].hex(),"extendedLayoutVerified":False,"timestamp":0}
                e.update({k:"0" for k in ("lpRaw","poolBaseRaw","poolQuoteRaw","baseRaw","quoteRaw","lpSupplyRaw")})
                e.update({k:key for k in ("pool","user","userBaseAccount","userQuoteAccount","userLpAccount")})
                v={"type":"LIQUIDITY_EVENT","receiptId":1,"receiptHash":"hash","signature":"sig","slot":1,"ordinal":0,"receivedAtMs":1,"event":e}
                summary={"type":"SUMMARY","after":0,"through":1,"scope":"PINNED_PROGRAM_LOGS_ONLY","liquidityEvents":1,"fullSuccessfulLogReceipts":1,"excludedLogReceipts":0,"otherReceiptKinds":0}
                path=Path(temp)/"fixture.jsonl"
                def write():
                    path.write_text(json.dumps(v)+"\n"+json.dumps(summary)+"\n")
                write()
                r=m.withdrawal_research(db,path,1)
                self.assertEqual(r["mappedOpaqueTailEvents"],1)
                self.assertEqual(len(r["events"]),1)
                db.executescript("CREATE TABLE IF NOT EXISTS recovery(kind TEXT,key TEXT,last_reason TEXT);CREATE TABLE IF NOT EXISTS event(key TEXT,receipt_id INTEGER,slot INTEGER,state TEXT,body TEXT,program TEXT,name TEXT);")
                db.execute("DELETE FROM pool")
                db.execute("INSERT INTO recovery VALUES('pool',?,'POOL_OUTSIDE_CANONICAL_SCOPE')",(key,))
                r=m.withdrawal_research(db,path,1)
                self.assertEqual(r["unmappedEvents"],1)
                self.assertEqual(r["unmappedWitnesses"][0]["receiptId"],1)
                self.assertEqual(r["unmappedPoolDiagnostics"][0]["classification"],"OUTSIDE_CANONICAL_SCOPE_RECOVERY_REASON")
                self.assertEqual(r["allDecodedWithdrawals"],int(kind=="WITHDRAW"))
                db.execute("INSERT INTO pool VALUES(?,?,?)",(key,"mint","quote"))
                e["opaqueTailHex"]="0000000000000000"
                write()
                with self.assertRaisesRegex(ValueError,"opaque liquidity extension mismatch"):
                    m.withdrawal_research(db,path,1)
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
