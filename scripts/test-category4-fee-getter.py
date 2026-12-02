import importlib.util
import unittest
import base64
import struct
from pathlib import Path
spec=importlib.util.spec_from_file_location("b2",Path(__file__).with_name("category4-fee-getter.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def fees(self,r):return dict(zip(m.RATE_KEYS,r))
    def test_tiers(self):
        t=[{"market_cap_lamports_threshold":0,"fees":self.fees([2,93,30])},{"market_cap_lamports_threshold":420,"fees":self.fees([20,5,95])}]
        self.assertEqual(m.tier(t,419),t[0]);self.assertEqual(m.tier(t,420),t[1])
        with self.assertRaises(ValueError):m.tier(t[::-1],420)
        with self.assertRaises(ValueError):m.tier(t,2**128)
    def test_wire(self):
        payer="11111111111111111111111111111111"
        cfg=m.m.pda(m.m.FEE,b"fee_config",m.m.n.decode(m.m.AMM))
        b=base64.b64decode(m.wire(payer,cfg,420,m.m.USDC))
        self.assertEqual(b[:65],bytes([1])+bytes(64))
        self.assertEqual(b[65:69],bytes([1,0,3,4]))
        self.assertEqual(b[197:229],bytes(32))
        self.assertEqual(b[229:235],bytes([1,3,2,1,2,57]))
        self.assertEqual(b[235:243],m.GET_FEES)
        self.assertEqual(int.from_bytes(b[244:260],"little"),420)
        self.assertEqual(b[260:],m.m.n.decode(m.m.USDC))
    def test_simulation_return(self):
        config={"owner":m.m.FEE,"data":[base64.b64encode(b"abc").decode(),"base64"]}
        p={"captureSlot":10,"feeConfigAccount":config}
        expected=self.fees([20,5,95])
        r={"context":{"slot":11},"value":{"err":None,"returnData":{"programId":m.m.FEE,"data":[base64.b64encode(struct.pack("<QQQ",20,5,95)).decode(),"base64"]},"accounts":[config]}}
        self.assertEqual(m.verify(p,420,expected,r)["status"],"NATIVE_FEE_GETTER_EXACT")
        r["value"]["accounts"]=[]
        self.assertEqual(m.verify(p,420,expected,r)["status"],"FEE_GETTER_UNRECONCILED")
        r["value"]["err"]="failed"
        self.assertEqual(m.verify(p,420,expected,r)["status"],"SIMULATION_NOT_SUCCESSFUL")
    def test_usdc_mint(self):
        self.assertEqual(len(m.m.n.decode(m.m.USDC)),32)
        self.assertEqual(m.m.USDC,"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
if __name__=="__main__":unittest.main()
