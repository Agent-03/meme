import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7i-counter-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_creator_pattern(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        c=p|{"creator":10,"rawQuote":920}
        z=m.isolated_sweep(p,c,{"fields":{"amount":"80","bucket":7}})
        self.assertEqual(z["pattern"],"CREATOR_COUNTER_PATTERN")
        self.assertTrue(z["positiveSingleCounterAndVaultMatch"])
        self.assertTrue(z["adjustedQuoteUnchanged"])
        self.assertFalse(z["bucketRoleVerified"])
    def test_protocol_pattern(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        z=m.isolated_sweep(p,p|{"protocol":0,"rawQuote":900},{"fields":{"amount":"100","bucket":7}})
        self.assertEqual(z["pattern"],"PROTOCOL_COUNTER_PATTERN")
    def test_unexplained_vault(self):
        p={"protocol":100,"creator":90,"rawQuote":1000,"base":2000,"offset":-20}
        z=m.isolated_sweep(p,p|{"protocol":0,"rawQuote":901},{"fields":{"amount":"100","bucket":0}})
        self.assertFalse(z["positiveSingleCounterAndVaultMatch"])
    def test_receipt_duplicates_preserve_occurrences(self):
        e={"name":"SweepPoolFeeEvent","payload":"abc","fields":{}}
        r={"signature":"1"*64,"slot":1,"receiptId":1,"report":{"events":[e,e],"truncated":False,"failedInvocation":False,"mixedOrderUnverified":False,"rejected":0}}
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2}])
        self.assertEqual(len(events),2);self.assertFalse(blocked);self.assertEqual(c["duplicateReceiptsCollapsed"],1)
        events,blocked,c=m.deduplicate([r,r|{"receiptId":2,"report":r["report"]|{"events":[e]}}])
        self.assertFalse(events);self.assertEqual(len(blocked),2)
if __name__=="__main__":unittest.main()
