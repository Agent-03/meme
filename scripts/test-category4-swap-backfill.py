import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("category4-swap-backfill.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_partition(self):
        self.assertEqual(m.windows(10,1000011),[(10,500010),(500010,1000010),(1000010,1000011)])
    def test_report_provenance(self):
        p={"projectionCursor":100,"projectionHash":"end"}
        r={"after":10,"through":20,"hash":"range"}
        z={"phase":"RUST.4-FULL-C.1I","committed":False,"afterExclusive":10,"throughInclusive":20,"archiveCheckpointHash":"range",
           "projectionCursor":100,"projectionCheckpointHash":"end","receiptsScanned":10,"rpcRequests":0}
        m.verify(z,p,r,"check")
        with self.assertRaises(ValueError):m.verify(z,p,r,"apply")
if __name__=="__main__":unittest.main()
