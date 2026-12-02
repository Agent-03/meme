import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("reserve",Path(__file__).with_name("category4-prospective-v3.py"))
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
class Tests(unittest.TestCase):
    def test_complete_writable_scope(self):
        import collections
        scope={("s",1):{"writable":{"pool","vault"},"payloads":collections.Counter({"aa":1}),"knownAmmInstructionsOnly":False}}
        self.assertTrue(v.scoped_payloads(scope,"s",1,{"aa":1}))
        self.assertFalse(v.scoped_payloads(scope,"s",1,{"aa":2}))
        self.assertFalse(v.scoped_payloads(scope,"s",2,{"aa":1}))
        self.assertTrue(v.nr.may_touch(scope["s",1],{("pool","a","b")}))
        self.assertFalse(v.nr.may_touch(scope["s",1],{("other","c","d")}))
    def test_source_only_not_recipient_pass(self):
        event={"signature":"s","slot":1,"payload":"aa"}
        row={"payload":"aa","event":"SweepPoolFeeEvent","poolVaultAddressBound":True,"argumentsAndRoleExact":True,"scopedTransfersExact":True,"poolSourceExact":True}
        result={"status":"UNRECONCILED","archivePayloadMultiplicityExact":True,"events":[row]}
        self.assertTrue(v.sweep_exact(event,{("s",1):result}))
        row["poolSourceExact"]=False
        self.assertFalse(v.sweep_exact(event,{("s",1):result}))
        self.assertEqual(result["status"],"UNRECONCILED")
if __name__=="__main__":unittest.main()
