import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("replay",Path(__file__).with_name("rust7i-counter-replay.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def setUp(self):
        self.p={"base":2000,"rawQuote":1000,"protocol":100,"creator":150,"offset":-250}
    def test_sweep_preserves_both_pricing_and_adjusted(self):
        c=self.p|{"rawQuote":900,"protocol":0,"offset":-150}
        v=m.comparison(self.p,c,[{"kind":"SWEEP","role":"PROTOCOL","amount":100,"key":"s"}])
        self.assertTrue(v["allEndpointsExact"]);self.assertTrue(v["effectiveQuoteExact"]);self.assertTrue(v["adjustedQuoteExact"])
    def test_trade_and_creator_sweep(self):
        t={"kind":"TRADE","key":"t","protocolDelta":5,"creatorDelta":10,"baseDelta":-20,"quoteDelta":115,
           "reportedCreatorCounter":160,"reportedOffset":-250,"preBase":2000,"preRawQuote":1000,"recipientDefault":True,"instruction":"buy_v2"}
        s={"kind":"SWEEP","key":"s","role":"CREATOR","amount":160}
        c={"base":1980,"rawQuote":955,"protocol":105,"creator":0,"offset":-105}
        v=m.comparison(self.p,c,[t,s])
        self.assertTrue(v["allEndpointsExact"]);self.assertTrue(v["allTradePreReservesExact"])
        self.assertTrue(v["observations"][0]["creatorPostExact"]);self.assertFalse(v["observations"][0]["creatorPreExact"])
    def test_counter_underflow(self):
        v=m.comparison(self.p,self.p,[{"kind":"SWEEP","role":"CREATOR","amount":151,"key":"s"}])
        self.assertEqual(v["invalidStep"],"s");self.assertFalse(v["allEndpointsExact"])
    def test_residual_not_fitted(self):
        c=self.p|{"offset":-249}
        v=m.comparison(self.p,c,[])
        self.assertEqual(v["residuals"]["offset"],1);self.assertFalse(v["allEndpointsExact"])
if __name__=="__main__":unittest.main()
