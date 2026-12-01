#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("probe",Path(__file__).with_name("rust7m-rpc-probe.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class ProbeTests(unittest.TestCase):
    def test_instruction_and_event(self):
        w={"signature":"sig","slot":42}
        data=m.m.b58(bytes.fromhex("3da9bcbf99952a61"))
        event=m.m.b58(m.CPI+bytes([117,123,228,182,161,168,220,214])+bytes(88))
        tx={"slot":42,"transaction":{"signatures":["sig"],"message":{"instructions":[{"programId":m.PUMP,"data":data}]}},
            "meta":{"err":None,"innerInstructions":[{"index":0,"instructions":[{"programId":m.PUMP,"data":event}]}],"logMessages":[]}}
        r=m.inspect(tx,w)
        self.assertEqual(r["counts"]["instruction:set_mayhem_virtual_params"],1)
        self.assertEqual(r["counts"]["event:UpdateMayhemVirtualParamsEvent"],1)
        tx["slot"]=43;self.assertEqual(m.inspect(tx,w)["status"],"IDENTITY_MISMATCH")
    def test_selection(self):
        rows=[{"signature":str(i),"receiptId":i,"coherentOtherReserves":True,"quoteSymbol":"SOL","side":"buy","residualRaw":["0",str(i)]} for i in range(5)]
        self.assertEqual(len(m.choose(rows,2)),2)
        self.assertEqual(m.b58decode("111"),bytes(3))
    def test_holdout_exclusion_and_reproducibility(self):
        rows=[{"signature":str(i),"eventKey":str(i),"mint":str(i//2),"receiptId":i,
            "coherentOtherReserves":True,"quoteSymbol":"SOL","side":"buy","residualRaw":["0",str(i)]} for i in range(10)]
        selected=m.choose_holdout(rows,4,{"0","1"},{"0"})
        self.assertEqual(len(selected),4)
        self.assertEqual(len({w["mint"] for w in selected}),4)
        self.assertFalse({"0","1"} & {w["signature"] for w in selected})
        self.assertEqual(selected,m.choose_holdout(list(reversed(rows)),4,{"0","1"},{"0"}))
if __name__=="__main__":unittest.main()
