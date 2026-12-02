import base64
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("amm",Path(__file__).with_name("category4-independent-economics-v2.py"))
e=importlib.util.module_from_spec(spec);spec.loader.exec_module(e)
class Tests(unittest.TestCase):
    def test_loader_identity_and_deployment(self):
        owner="BPFLoaderUpgradeab1e11111111111111111111111"
        self.assertEqual(len(e.n.decode(owner)),32)
        payload=bytes([3,0,0,0])+int(100).to_bytes(8,"little")+bytes([1])+bytes(32)+b"\x7fELF"+bytes(64)
        result={"context":{"slot":200},"value":{"owner":owner,"executable":False,"data":[base64.b64encode(payload).decode(),"base64"]}}
        self.assertEqual(e.program_data(result,150)["deploymentSlot"],100)
        with self.assertRaises(ValueError):e.program_data(result,201)
        result["value"]["owner"]=owner+"1"
        with self.assertRaises(ValueError):e.program_data(result,150)
if __name__=="__main__":unittest.main()
