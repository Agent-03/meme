import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("diag",Path(__file__).with_name("rust7i-replay-diagnostics.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_localizes_first_gap_without_repairing_original(self):
        p={"slot":10,"base":100,"rawQuote":1000,"offset":-10,"creator":10}
        t={"kind":"TRADE","slot":12,"key":"t","preBase":90,"preRawQuote":1100,"reportedOffset":-10,"reportedCreatorCounter":12,
           "protocolDelta":0,"creatorDelta":2,"baseDelta":-5,"quoteDelta":52}
        c={"slot":15,"base":85,"rawQuote":1152,"offset":-12,"creator":12}
        g=m.local_gaps({"previous":p,"current":c,"steps":[t]})
        self.assertEqual(g[0]["residuals"]["base"],-10)
        self.assertFalse(g[0]["rawReservesExact"]);self.assertTrue(g[1]["rawReservesExact"])
    def test_sweep_only(self):
        p={"slot":10,"base":100,"rawQuote":1000,"offset":-10,"creator":10}
        c=p|{"slot":15,"rawQuote":990,"offset":0,"creator":0}
        g=m.local_gaps({"previous":p,"current":c,"steps":[{"kind":"SWEEP","role":"CREATOR","amount":10}]})
        self.assertTrue(all(x==0 for x in g[0]["residuals"].values()))
    def test_late_sum_no_subset_fitting(self):
        g={"fromSlot":10,"toSlot":15,"residuals":{"base":-10}}
        x={"slot":12,"baseDelta":-10}
        self.assertTrue(m.late_base_candidate([x],g)["matchesBaseResidual"])
        self.assertFalse(m.late_base_candidate([x,{"slot":13,"baseDelta":1}],g)["matchesBaseResidual"])
        self.assertFalse(m.late_base_candidate([x,{"slot":15,"baseDelta":0}],g)["matchesBaseResidual"])
        self.assertFalse(m.late_base_candidate([x,{"slot":13,"baseDelta":None}],g)["matchesBaseResidual"])
    def test_raw_event_amount(self):
        self.assertEqual(m.event_base("BuyEvent",{"base_amount_out":"10"}),-10)
        self.assertEqual(m.event_base("SellEvent",{"base_amount_in":"10"}),10)
        self.assertIsNone(m.event_base("SellEvent",{}))
if __name__=="__main__":unittest.main()
