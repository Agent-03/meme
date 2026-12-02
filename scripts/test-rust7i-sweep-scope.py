import base64
import hashlib
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("scope",Path(__file__).with_name("rust7i-sweep-scope.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_discriminators(self):
        for name,role in (("sweep_creator_fee","CREATOR"),("sweep_protocol_fee","PROTOCOL")):
            self.assertEqual(m.IX[hashlib.sha256(("global:"+name).encode()).digest()[:8]],role)
    def test_scoped_logs(self):
        p=m.n.AMM;b=m.DISC+b"abc";data="Program data: "+base64.b64encode(b).decode()
        logs=[f"Program {p} invoke [1]","Program log: Instruction: SweepCreatorFee",data,data,f"Program {p} success"]
        self.assertEqual(m.log_scopes(logs),[(b.hex(),"CREATOR")]*2)
        self.assertIsNone(m.log_scopes(logs[:-1]))
    def test_sibling_not_attributed(self):
        p=m.n.AMM;b=m.DISC+b"abc";data="Program data: "+base64.b64encode(b).decode()
        logs=[f"Program {p} invoke [1]","Program log: Instruction: SweepProtocolFee",f"Program {p} success",f"Program {p} invoke [1]",data,f"Program {p} success"]
        self.assertEqual(m.log_scopes(logs),[(b.hex(),None)])
    def test_failed_parent(self):
        p=m.n.AMM;b=m.DISC+b"abc";data="Program data: "+base64.b64encode(b).decode();outer="11111111111111111111111111111111"
        logs=[f"Program {outer} invoke [1]",f"Program {p} invoke [2]","Program log: Instruction: SweepProtocolFee",data,f"Program {p} success",f"Program {outer} failed: error"]
        self.assertIsNone(m.log_scopes(logs))
if __name__=="__main__":unittest.main()
