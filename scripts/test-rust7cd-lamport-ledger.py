#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("ledger",Path(__file__).with_name("rust7cd-lamport-ledger.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def ix(program,typ,info,height=None):
    v={"programId":program,"parsed":{"type":typ,"info":info}}
    if height is not None:v["stackHeight"]=height
    return v
def fixture():
    S,T,A=m.SYSTEM,m.LEGACY,m.ATA
    tx={"transaction":{"message":{"accountKeys":["wallet","temp","vault"],"instructions":[
      ix(A,"createIdempotent",{"account":"temp","mint":m.WSOL,"tokenProgram":T,"wallet":"wallet"}),
      ix(S,"transfer",{"source":"wallet","destination":"temp","lamports":100}),
      ix(T,"syncNative",{"account":"temp"}),
      ix(T,"transferChecked",{"source":"temp","destination":"vault","mint":m.WSOL,"tokenAmount":{"amount":"80"}}),
      ix(T,"closeAccount",{"account":"temp","destination":"wallet","owner":"wallet"})]}},
      "meta":{"fee":5,"preBalances":[1000,0,500],"postBalances":[915,0,580],
      "preTokenBalances":[{"accountIndex":2,"mint":m.WSOL}],"postTokenBalances":[{"accountIndex":2,"mint":m.WSOL}],
      "innerInstructions":[{"index":0,"instructions":[
      ix(S,"createAccount",{"source":"wallet","newAccount":"temp","owner":T,"space":165,"lamports":20},2),
      ix(T,"initializeAccount3",{"account":"temp","owner":"wallet","mint":m.WSOL},2)]}]}}
    return tx
class Tests(unittest.TestCase):
    def test_exact_lifecycle(self):
        tx=fixture();L=m.ledger(tx)
        self.assertTrue(L["knownOperationReplayExact"])
        self.assertEqual(L["rentWitnesses"][0]["lamports"],20)
        z=m.lifecycle(tx,"temp",L,80)
        self.assertTrue(z["passed"],z)
        self.assertEqual(z["epochs"][0]["refundLamports"],40)
        self.assertEqual(z["epochs"][0]["otherRefundLamports"],20)
    def test_nonzero_residual_fails(self):
        tx=fixture();tx["meta"]["postBalances"][0]+=1
        L=m.ledger(tx)
        self.assertFalse(L["knownOperationReplayExact"])
        self.assertFalse(m.lifecycle(tx,"temp",L,80)["passed"])
    def test_rent_missing_not_inferred(self):
        tx=fixture();tx["transaction"]["message"]["instructions"][0]={"programId":"other","accounts":["temp"]}
        L=m.ledger(tx)
        self.assertTrue(L["endpointExact"])
        self.assertFalse(m.lifecycle(tx,"temp",L,80)["checks"]["rentWitnessAvailable"])
    def test_unknown_native_instruction_fails(self):
        tx=fixture();tx["transaction"]["message"]["instructions"].append(ix(m.SYSTEM,"unsupported",{}))
        L=m.ledger(tx)
        self.assertFalse(L["knownOperationReplayExact"])
    def test_mint_conflict_fails(self):
        tx=fixture();tx["meta"]["postTokenBalances"][0]["mint"]="different"
        L=m.ledger(tx)
        self.assertTrue(L["mintConflicts"])
        self.assertFalse(L["knownOperationReplayExact"])
if __name__=="__main__":unittest.main()
