import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("inventory",Path(__file__).with_name("rust7i-liability-inventory.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_default_buy_retention(self):
        w={"side":"buy","fields":{"ix_name":"buy_v2","protocol_fee_recipient":m.ZERO,"buyback_fee":"5"}}
        self.assertEqual(m.retained_candidate(w,{"fees":(2,10,3,0),"payment":115,"gross":100}),
                         {"protocolRetained":5,"creatorRetained":3,"lp":2,"vaultDelta":110})
    def test_default_sell_retention(self):
        w={"side":"sell","fields":{"ix_name":"sell_v2","protocol_fee_recipient":m.ZERO,"buyback_fee":"5"}}
        self.assertEqual(m.retained_candidate(w,{"fees":(2,10,3,0),"payment":85,"gross":100})["vaultDelta"],-90)
    def test_unknown_not_zero(self):
        w={"side":"buy","fields":{"ix_name":"buy","protocol_fee_recipient":m.ZERO,"buyback_fee":"5"}}
        self.assertIsNone(m.retained_candidate(w,{"fees":(2,10,3,0),"payment":115,"gross":100}))
    def test_no_same_slot_comparison(self):
        p={"slot":1,"receipt":1,"received":1,"chain":1}
        self.assertIsNone(m.compare(p,p|{"receipt":2}))
if __name__=="__main__":unittest.main()
