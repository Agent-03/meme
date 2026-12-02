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
    def test_pinned_lp_account_count(self):
        from unittest.mock import patch
        import struct
        pubkeys=[m.b58(bytes([i])*32) for i in range(1,16)]
        pubkeys[11]="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        pubkeys[12]="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        pubkeys[14]=m.n.AMM
        f={k:1 for k,t in m.LP["WithdrawEvent"]["fields"]}
        for k,j in zip(("pool","user","user_base_token_account","user_quote_token_account","user_pool_token_account"),(0,2,6,7,8)):f[k]=pubkeys[j]
        p={"outer":0,"index":-1,"height":1,"payload":m.a.hashlib.sha256(b"global:withdraw").digest()[:8]+struct.pack("<QQQ",1,1,1),"ix":{"accounts":pubkeys,"programId":m.n.AMM}}
        e={"outer":0,"index":0,"height":2,"payload":m.n.CPI+b"payload","ix":{"programId":m.n.AMM}}
        with patch.object(m,"prefix",return_value=("WithdrawEvent",f,bytes(8))):
            self.assertEqual(m.inspect([p,e],1,{})["status"],"PARENT_LAYOUT_MISMATCH")
            self.assertEqual(m.inspect([p,e],1,{},True)["status"],"SETTLEMENT_UNRECONCILED")
            pubkeys[11]=pubkeys[0]
            self.assertEqual(m.inspect([p,e],1,{},True)["status"],"LP_TOKEN_PROGRAM_MISMATCH")
if __name__=="__main__":unittest.main()
