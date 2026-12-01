#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("holdout",Path(__file__).with_name("rust7cd-holdout.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_fee_model(self):
        f={"ix_name":"buy_exact_quote_in","coin_creator":"present","lp_fee_basis_points":"2",
           "protocol_fee_basis_points":"93","coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"30",
           "lp_fee":"114726","protocol_fee":"5334756","coin_creator_fee":"0","cashback":"1720889",
           "user_quote_amount_in":"573629629"}
        # Derive net from the fixed observed budget only for fixture construction.
        z=m.model.calculate(f,(904275069780158,19573108196,904275069780158,19573108196),25747045324118,580800000,"buy")
        f["user_quote_amount_in"]=str(z["gross"])
        w={"kind":"EXACT_INPUT","side":"buy","fields":f,"reserveState":["904275069780158","19573108196","904275069780158","19573108196"],
           "baseRaw":"25747045324118","eventQuoteRaw":"580800000"}
        self.assertTrue(all(m.evaluate(w)[1].values()))
        f["cashback"]="0";self.assertFalse(m.evaluate(w)[1]["fourFeesExact"])
    def test_sell_and_missing_rate(self):
        f={"coin_creator":"present","lp_fee_basis_points":"0","protocol_fee_basis_points":"100",
           "coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"100","lp_fee":"0","protocol_fee":"1",
           "coin_creator_fee":"0","cashback":"1","user_quote_amount_out":"98"}
        w={"kind":"SELL","side":"sell","fields":f,"reserveState":["900","1000","900","1000"],"baseRaw":"100","eventQuoteRaw":"100"}
        self.assertTrue(all(m.evaluate(w)[1].values()))
        del f["cashback_fee_basis_points"];self.assertFalse(m.evaluate(w)[1]["modelAvailable"])
    def test_token_balance_delta(self):
        b=lambda n:{"accountIndex":0,"mint":"mint","owner":"owner","programId":"token","uiTokenAmount":{"amount":str(n),"decimals":6}}
        tx={"transaction":{"message":{"accountKeys":[{"pubkey":"account"}]}},"meta":{"preTokenBalances":[b(200)],"postTokenBalances":[b(125)]}}
        self.assertEqual(m.balance_delta(tx,"account"),{"mint":"mint","netDebitRaw":"75"})
        tx["meta"]["postTokenBalances"]=[];self.assertIsNone(m.balance_delta(tx,"account"))
    def test_coverage_unknown_is_not_zero(self):
        w={"kind":"SELL","quoteSymbol":"SOL","fields":{"coin_creator":m.d.ZERO}}
        c=m.coverage([w]);self.assertIn("CASHBACK_ZERO",c["cashback"]["missing"])
        self.assertFalse(m.covered(c))
    def test_deterministic_distinct_sample(self):
        # Base58 leading 1s plus a small last digit yield 64 decoded bytes.
        rows=[]
        for i in range(30):
            kind=("EXACT_INPUT","STANDARD_BUY","SELL")[i%3]
            rows.append({"eventKey":str(i),"signature":"1"*63+m.native.ALPHABET[i+1],"mint":str(i),
                         "nativeEventPayload":"ab","kind":kind,"quoteSymbol":"SOL","side":"sell" if kind=="SELL" else "buy",
                         "fields":{"ix_name":"buy_exact_quote_in" if kind=="EXACT_INPUT" else "buy","coin_creator":"x","cashback_fee_basis_points":"0"}})
        s=m.sample(rows)
        self.assertEqual(len(s),24)
        self.assertEqual(len({w["signature"] for w in s}),24)
        self.assertEqual(s,m.sample(list(reversed(rows))))
        for kind in ("EXACT_INPUT","STANDARD_BUY","SELL"):self.assertGreaterEqual(sum(w["kind"]==kind for w in s),2)
if __name__=="__main__":unittest.main()
