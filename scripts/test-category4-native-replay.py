import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("replay",Path(__file__).with_name("category4-native-replay.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_scope_requires_payload_and_known_instruction(self):
        s={("sig",1):{"writable":{"a"},"payloads":{"p":2},"knownAmmInstructionsOnly":True}}
        self.assertTrue(m.can_scope(s,"sig",1,{"p":2}))
        self.assertFalse(m.can_scope(s,"sig",1,{"p":3}))
        self.assertFalse(m.can_scope(s,"sig",2,{"p":1}))
        s[("sig",1)]["knownAmmInstructionsOnly"]=False
        self.assertFalse(m.can_scope(s,"sig",1,{"p":1}))
    def test_scope_never_ignores_pool_write_or_unstable_identity(self):
        s={"writable":{"vault"}}
        self.assertTrue(m.may_touch(s,{("pool","base","vault")}))
        self.assertFalse(m.may_touch(s,{("pool","base","other")}))
        self.assertTrue(m.may_touch(s,{("pool","base","vault"),("pool","base","other")}))
        self.assertTrue(m.may_touch(None,{("pool","base","other")}))
    def test_rejected_lp_only_zero_suffix_and_all_occurrences(self):
        raw=bytes(m.native.LP["WithdrawEvent"]["discriminator"])+bytes(256);p=raw.hex()
        z={"type":"LP_EVENTS","signature":"sig","report":{"rejected":1,"unknown":[{"payload":p,"reason":"TRAILING_BYTES"}]}}
        s={("sig",1):{"payloads":{p:1},"knownAmmInstructionsOnly":True}}
        self.assertTrue(m.rejects_can_scope(z,s,1))
        z["report"]["rejected"]=2
        self.assertFalse(m.rejects_can_scope(z,s,1))
        z["report"]["rejected"]=1;z["type"]="FEE_EVENTS"
        self.assertFalse(m.rejects_can_scope(z,s,1))
if __name__=="__main__":unittest.main()
