import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("settlement",Path(__file__).with_name("category4-native-settlement.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_withdraw_tail_opaque(self):
        d=bytes(m.LP["WithdrawEvent"]["discriminator"])
        b=d+bytes(248)
        self.assertEqual(m.prefix(b)[2],b"")
        self.assertEqual(m.prefix(b+bytes([1])*8)[2],bytes([1])*8)
        self.assertIsNone(m.prefix(b+b"x"))
        self.assertIsNone(m.prefix(b[:-1]))
    def test_base58(self):
        self.assertEqual(m.b58(bytes(32)),"1"*32)
        self.assertEqual(m.n.decode(m.b58(bytes(range(32)))),bytes(range(32)))
    def test_parent_scope(self):
        seq=[{"outer":0,"height":1},{"outer":0,"height":2},{"outer":0,"height":3},{"outer":0,"height":2}]
        self.assertEqual(m.parent_scope(seq,2),(seq[1],[seq[2]]))
        seq[1]["height"]=None
        self.assertIsNone(m.parent_scope(seq,2))
    def test_missing_balance_not_zero(self):
        self.assertIsNone(m.delta([{},{}],"a","m"))
        self.assertEqual(m.delta([{"a":("m","o","p",20)},{"a":("m","o","p",15)}],"a","m"),-5)
        self.assertIsNone(m.delta([{"a":("m","o","p",20)},{"a":("m","different","p",15)}],"a","m"))
if __name__=="__main__":unittest.main()
