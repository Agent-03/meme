import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("b1",Path(__file__).with_name("category4-account-state.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_known_canonical_pool(self):
        self.assertEqual(m.canonical_pool("EMji7tq1468hVcoqUXSuGfMKWN7QQaZ8QhBCeESpump",m.SOL),"EuALFTvNP3yr8k8rqzvMM8w9S1ZKoh6N4adJiGLo9r67")
    def test_config_bounds(self):
        r=m.Reader(bytes(4));self.assertEqual(r.read("u32"),0)
        with self.assertRaises(ValueError):r.read("u8")
        with self.assertRaises(ValueError):m.Reader(bytes([2])).read("bool")
        with self.assertRaises(ValueError):m.Reader((1025).to_bytes(4,"little")).read({"vec":"u8"})
    def test_extensions(self):
        self.assertEqual(m.extensions(bytes(82),82,1,m.TOKEN22),[])
        b=bytes(165)+bytes([1,19,0,1,0,42])
        self.assertEqual(m.extensions(b,82,1,m.TOKEN22)[0]["type"],19)
        with self.assertRaises(ValueError):m.extensions(b,82,1,m.LEGACY)
        with self.assertRaises(ValueError):m.extensions(b[:-1],82,1,m.TOKEN22)
        with self.assertRaises(ValueError):m.extensions(b+b[166:],82,1,m.TOKEN22)
    def test_saved_summary_no_mutation_and_digest(self):
        import copy
        raw={"context":{"slot":1},"value":[]}
        capture={"rawResponse":raw,"responseSha256":m.a.digest(m.a.h.stable(raw)),
                 "inspection":{"accounts":{"pool":{"fields":{"protocol_fees":1,"other":2}}}}}
        report={"phase":"RUST.4-FULL-A.4-B.1","failure":{"previous":{"pool":"p"},"current":{},"comparison":{},"steps":[]},
                "failureMarketEvidence":[],"accountCaptures":[capture],"rpcRequests":2,"rpcStopped":None}
        before=copy.deepcopy(report)
        result=m.summarize(report,Path("saved.json"))
        self.assertEqual(result["failure"]["pool"],"p")
        self.assertNotIn("rawResponse",result["accountCaptures"][0])
        self.assertEqual(result["accountCaptures"][0]["inspection"]["accounts"]["pool"]["fields"],{"protocol_fees":1})
        self.assertEqual(report,before)
        capture["responseSha256"]="bad"
        with self.assertRaises(ValueError):m.summarize(report,Path("saved.json"))
if __name__=="__main__":unittest.main()
