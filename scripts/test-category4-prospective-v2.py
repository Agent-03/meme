import importlib.util
import unittest
from pathlib import Path
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
m=load("v2","category4-prospective-v2.py")
class Tests(unittest.TestCase):
    def test_lp_suffix_scope_only(self):
        for disc,(name,fields) in m.native.SCHEMAS.items():
            if name not in m.native.LP:continue
            prefix=disc+b"".join(bytes(32 if ty=="pubkey" else 1 if ty=="u8" else 8) for _,ty in fields)
            self.assertEqual(m.native.prefix(prefix)[2],b"")
            self.assertEqual(m.native.prefix(prefix+bytes(8))[2],bytes(8))
            self.assertIsNone(m.native.prefix(prefix+bytes(7)+b"\x01"))
            z={"type":"LP_EVENTS","signature":"s","report":{"rejected":1,"unknown":[{"payload":(prefix+bytes(8)).hex(),"reason":"TRAILING_BYTES"}]}}
            self.assertFalse(m.excluded_lp_verified(z,{}, {},1))
    def test_sweep_requires_native_endpoint_and_binding(self):
        event={"signature":"s","slot":1,"payload":"aa"}
        result={"status":"NATIVE_SETTLEMENT_CANDIDATE","archivePayloadMultiplicityExact":True,"events":[{"payload":"aa","event":"SweepPoolFeeEvent","poolVaultAddressBound":True,"argumentsAndRoleExact":True,"scopedTransfersExact":True}]}
        self.assertTrue(m.sweep_exact(event,{("s",1):result}))
        result["events"][0]["poolVaultAddressBound"]=False
        self.assertFalse(m.sweep_exact(event,{("s",1):result}))
if __name__=="__main__":unittest.main()
