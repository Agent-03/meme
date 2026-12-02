import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("category4",Path(__file__).with_name("category4-accounting-evidence.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
SOL="So11111111111111111111111111111111111111112"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGkZwyTDt1v"
class Tests(unittest.TestCase):
    def tx(self):
        return {"transaction":{"message":{"accountKeys":[{"pubkey":SOL,"writable":True,"signer":True},{"pubkey":USDC,"writable":False,"signer":False}]}},
                "meta":{"preBalances":[100,1],"postBalances":[99,1]}}
    def test_complete_keys(self):
        self.assertEqual(m.writable_accounts(self.tx()),{SOL})
    def test_incomplete_and_readonly_mutation(self):
        t=self.tx();t["meta"]["postBalances"]=[99]
        self.assertIsNone(m.writable_accounts(t))
        t=self.tx();t["meta"]["postBalances"]=[99,2]
        self.assertIsNone(m.writable_accounts(t))
    def test_lookup_keys(self):
        t=self.tx();msg=t["transaction"]["message"];msg["accountKeys"][0]["source"]="transaction";msg["accountKeys"][1]["source"]="lookupTable"
        msg["addressTableLookups"]=[{"accountKey":SOL,"writableIndexes":[],"readonlyIndexes":[1]}]
        self.assertEqual(m.writable_accounts(t),{SOL})
        msg["addressTableLookups"][0]["readonlyIndexes"].append(2)
        self.assertIsNone(m.writable_accounts(t))
    def test_scope_not_eligibility(self):
        pairs=[({"slot":1,"receipt":1,"pool":SOL},{"slot":3,"receipt":2,"pool":SOL})];ident={SOL:{(SOL,"base","quote")}};targets=[{"slot":2,"signature":"s"}]
        for ws,expected in [([USDC],"TARGET_WRITABLE_SETS_DISJOINT"),([SOL],"POTENTIAL_POOL_WRITE"),(None,"UNRESOLVED_SCOPE")]:
            results={"s":{"writableAccounts":ws}}
            self.assertEqual(m.compare_scope(pairs,ident,targets,results)[0],{expected:1})
    def test_payload_inventory_no_layout_guess(self):
        z={"receiptId":1,"signature":None,"slot":"12","type":"LP_EVENTS","report":{"unknown":[{"payload":"010203040506070800","reason":"TRAILING"}]}}
        v=m.unknowns(z,{"0102030405060708":"DepositEvent"})[0]
        self.assertEqual(v["payloadBytes"],9);self.assertEqual(v["knownLayout"],"DepositEvent")
if __name__=="__main__":unittest.main()
