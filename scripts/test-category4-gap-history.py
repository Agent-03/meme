import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("gaps",Path(__file__).with_name("category4-gap-history.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_page_validation(self):
        sig=m.m.b58(bytes([1])*64);sig2=m.m.b58(bytes([2])*64)
        x={"signature":sig,"slot":100,"err":None};y={"signature":sig2,"slot":99,"err":None}
        self.assertTrue(m.page_valid([x,y],101,set()))
        self.assertFalse(m.page_valid([y,x],101,set()))
        self.assertFalse(m.page_valid([x,x],101,set()))
        self.assertFalse(m.page_valid([x],99,set()))
    def test_boundaries_not_applied(self):
        x={"previous":{"receipt":1,"slot":10,"base":100,"rawQuote":1000},"current":{"receipt":2,"slot":20,"base":100,"rawQuote":1000},"source":"TEST","pool":"p","vaults":{"base":"b","quote":"q"},"vaultBinding":"TEST","comparison":{"residuals":{}}}
        hist={k:{"hits":[],"status":"LOWER_BOUND_CROSSED","lowerBoundCrossed":True} for k in ("p","b","q")}
        self.assertTrue(m.summarize_case(x,hist,{})["nativeInteriorEndpointsExactCandidate"])
        hist["b"]["lowerBoundCrossed"]=False
        self.assertFalse(m.summarize_case(x,hist,{})["nativeInteriorEndpointsExactCandidate"])
    def test_missing_native_is_not_exact(self):
        x={"previous":{"receipt":1,"slot":10,"base":100,"rawQuote":1000},"current":{"receipt":2,"slot":20,"base":100,"rawQuote":1000},"source":"TEST","pool":"p","vaults":{"base":"b","quote":"q"},"vaultBinding":"TEST","comparison":{"residuals":{}}}
        hist={k:{"hits":[],"status":"LOWER_BOUND_CROSSED","lowerBoundCrossed":True} for k in ("p","b","q")}
        hist["p"]["hits"]=[{"signature":"sig","slot":15,"err":None}]
        z=m.summarize_case(x,hist,{})
        self.assertEqual(z["unavailableSuccessfulSignatures"],["sig"]);self.assertFalse(z["nativeInteriorEndpointsExactCandidate"])
if __name__=="__main__":unittest.main()
