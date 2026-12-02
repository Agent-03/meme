import base64
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("scope",Path(__file__).with_name("rust7i-payout-scope.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def setUp(self):
        self.identity={("base","quote","creator")}
    def test_cashback(self):
        e={"name":"ClaimCashbackEvent","fields":{"user":"external"}}
        self.assertFalse(m.payout_may_touch(e,"pool",self.identity))
        for user in ("pool","base","quote","creator",None):
            self.assertTrue(m.payout_may_touch(e|{"fields":{"user":user}},"pool",self.identity))
        self.assertTrue(m.payout_may_touch(e,"pool",set()))
    def test_creator_collection(self):
        f={"coin_creator":"other","coin_creator_vault_ata":"source","coin_creator_token_account":"dest"}
        e={"name":"CollectCoinCreatorFeeEvent","fields":f}
        self.assertFalse(m.payout_may_touch(e,"pool",self.identity))
        self.assertTrue(m.payout_may_touch(e|{"fields":f|{"coin_creator_token_account":"quote"}},"pool",self.identity))
        self.assertTrue(m.payout_may_touch(e|{"fields":f|{"coin_creator":"creator"}},"pool",self.identity))
        self.assertTrue(m.payout_may_touch(e|{"fields":f|{"coin_creator_token_account":None}},"pool",self.identity))
    def test_scope_and_sibling(self):
        name="ClaimCashbackEvent";label,disc=m.PAYOUTS[name];p=m.r.scope.n.AMM
        b=bytes.fromhex(disc)+b"fixture";data="Program data: "+base64.b64encode(b).decode()
        e={"name":name,"payload":b.hex(),"receiptIds":[1],"fields":{"user":"other"}}
        logs=[f"Program {p} invoke [1]","Program log: Instruction: "+label,data,f"Program {p} success"]
        z={"scopeLogs":logs,"report":{"events":[e]}}
        self.assertTrue(m.payout_attributed(e,{1:z}))
        self.assertFalse(m.payout_attributed(e,{1:z|{"scopeLogs":logs[:-1]}}))
        other=[f"Program {p} invoke [1]","Program log: Instruction: Buy",data,f"Program {p} success"]
        self.assertFalse(m.payout_attributed(e,{1:z|{"scopeLogs":other}}))
    def test_configuration_not_scoped(self):
        e={"name":"UpdateFeeConfigEvent","fields":{}}
        self.assertFalse(m.payout_attributed(e,{}))
        self.assertTrue(m.payout_may_touch(e,"pool",self.identity))
if __name__=="__main__":unittest.main()
