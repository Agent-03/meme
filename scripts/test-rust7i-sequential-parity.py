import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("oracle",Path(__file__).with_name("rust7i-sequential-parity.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_known_historical_smoke(self):
        v=m.oracle(m.INITIAL,(20,93,0,0),"external",["buy:100000000000","buy:100000000000","sell:200000000000"])
        self.assertEqual(v["cumulativeUserTradeQuoteFlowRaw"],"-55978986")
        self.assertEqual(v["final"]["rawQuote"],"448492348091")
        self.assertEqual(v["completedSteps"],3)
    def test_retained_sell_and_sweep(self):
        s=(1000,1000,100,50,200)
        v=m.oracle(s,(20,93,50,0),"retained-no-buyback",["buy:100","sweep-protocol:1","sweep-creator:1","sell:100"])
        self.assertEqual(v["completedSteps"],4)
        for row in v["steps"][1:3]:
            for k in ("effectiveQuoteRaw","adjustedQuoteHypothesisRaw"):
                self.assertEqual(row["before"][k],row["after"][k])
    def test_invalid_path_stops(self):
        s=(1000,1000,100,50,200)
        v=m.oracle(s,(0,0,0,0),"external",["buy:100","sweep-creator:51","sell:100"])
        self.assertEqual(v["firstRejectedIndex"],1)
        self.assertEqual(v["final"],v["steps"][0]["after"])
    def test_case_population(self):
        cases=list(m.cases())
        self.assertEqual(len(cases),24)
        self.assertEqual(len({c[0] for c in cases}),24)
        for label,route,rates,ops in cases:m.oracle(m.INITIAL,rates,route,ops)
if __name__=="__main__":unittest.main()
