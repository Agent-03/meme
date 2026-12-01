#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("rust7cd-residual-attribution.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_close_discriminator(self):
        self.assertEqual(m.CLOSE.hex(),"f945a4da9667548a")
    def test_replay_closure_funded_not_residual(self):
        tx={"transaction":{"message":{"accountKeys":["user","acc"]}},"meta":{"preBalances":[200,0],"postBalances":[200,0]}}
        L={"moves":[{"position":[0,-1],"kind":"transfer","source":"user","destination":"acc","amount":100}]}
        self.assertFalse(m.replay(tx,L,[])["endpointExact"])
        move={"position":[1,-1],"kind":"PUMPSWAP_ACCUMULATOR_CLOSE_CANDIDATE","source":"acc","destination":"user","amount":100}
        self.assertTrue(m.replay(tx,L,[move])["endpointExact"])
        self.assertFalse(m.replay(tx,L,[move|{"amount":99}])["endpointExact"])
    def test_distribution_not_injected(self):
        tx={"transaction":{"message":{"accountKeys":["user","fund","recipient"]}},"meta":{"preBalances":[200,0,0],"postBalances":[100,0,100]}}
        L={"moves":[{"position":[0,-1],"kind":"transfer","source":"user","destination":"fund","amount":100}]}
        self.assertEqual(m.replay(tx,L,[])["endpointResiduals"],{"fund":-100,"recipient":100})
if __name__=="__main__":unittest.main()
