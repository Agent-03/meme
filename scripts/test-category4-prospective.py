import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("c1",Path(__file__).with_name("category4-prospective.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_sweep_requires_endpoint_and_role(self):
        e={"signature":"s","slot":1,"payload":"p"}
        row={"payload":"p","event":"SweepPoolFeeEvent","poolVaultAddressBound":True,"argumentsAndRoleExact":True,"scopedTransfersExact":True}
        result={"status":"NATIVE_SETTLEMENT_CANDIDATE","archivePayloadMultiplicityExact":True,"events":[row]}
        v={("s",1):result}
        self.assertTrue(m.sweep_exact(e,v))
        row["poolVaultAddressBound"]=False;self.assertFalse(m.sweep_exact(e,v))
        row["poolVaultAddressBound"]=True;result["status"]="UNRECONCILED";self.assertFalse(m.sweep_exact(e,v))
        result["status"]="NATIVE_SETTLEMENT_CANDIDATE";result["events"]=[row,row];self.assertFalse(m.sweep_exact(e,v))
        self.assertFalse(m.sweep_exact(e,{}))
    def test_frozen_limits(self):
        self.assertEqual(m.SPAN,500000)
        self.assertEqual((m.MIN_ACTIVE,m.MIN_POOLS,m.MIN_DISCRIMINATING),(50,20,10))
        self.assertEqual(m.DEV_SLOT,476419241)
    def test_scope_does_not_release_pool_write(self):
        self.assertTrue(m.nr.may_touch({"writable":{"q"}},{("p","b","q")}))
        self.assertFalse(m.nr.may_touch({"writable":{"other"}},{("p","b","q")}))
if __name__=="__main__":unittest.main()
