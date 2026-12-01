#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("exit",Path(__file__).with_name("rust7m-exit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_capacity(self):
        r=(1000,1000,100,50)
        b=m.gross_capacity(r)
        self.assertEqual(b,53)
        self.assertEqual(m.a.gross(r,b,"sell"),50)
        self.assertIsNone(m.a.gross(r,b+1,"sell"))
        self.assertEqual(m.gross_capacity((1000,1000,100,0)),0)
        self.assertEqual(m.gross_capacity((1000,1,100,1)),0)
    def test_agent_fees_excluded(self):
        f={"mayhem_mode":True,"user":"ordinary","quote_transfer_fee":"0","block0_fee":"0","fee_basis_points":"95","creator_fee_basis_points":"30"}
        self.assertEqual(m.fee_rates(f,"ordinary"),(95,30))
        f["user"]=m.AUTHORITY
        self.assertIsNone(m.fee_rates(f,m.AUTHORITY))
        f["user"]="ordinary";f["fee_basis_points"]="0";f["creator_fee_basis_points"]="0"
        self.assertIsNone(m.fee_rates(f,"ordinary"))
    def test_separate_rates(self):
        r=(1000,1000,100,50)
        z=m.scenario(r,13,(95,30),(0,0))
        self.assertEqual(z["baseAmountRaw"],"10")
        self.assertEqual(z["conditionalBuyCostRaw"],"13")
        self.assertEqual(z["sameStateNetSaleRaw"],"9")
if __name__=="__main__":unittest.main()
