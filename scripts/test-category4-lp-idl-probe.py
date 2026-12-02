import unittest
import importlib.util
from pathlib import Path
import hashlib
import zlib
spec=importlib.util.spec_from_file_location("probe",Path(__file__).with_name("category4-lp-idl-probe.py"))
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
class Tests(unittest.TestCase):
    def test_legacy(self):
        raw=b'{"events":[]}'
        z=zlib.compress(raw)
        head=hashlib.sha256(b"internal:IdlAccount").digest()[:8]+bytes(32)+len(z).to_bytes(4,"little")
        self.assertEqual(p.decode_legacy(head+z),raw)
        with self.assertRaises(ValueError):p.decode_legacy(head+z[:-1])
    def test_pmp(self):
        raw=b'{"types":[]}'
        pk=bytes(range(32))
        h=bytes([2])+pk+bytes(32)+bytes([1,1])+p.SEED+bytes([1,0,1,0])+len(raw).to_bytes(4,"little")+bytes(5)
        self.assertEqual(len(h),96)
        self.assertEqual(p.decode_pmp(h+raw,pk,None),raw)
        with self.assertRaises(ValueError):p.decode_pmp(h+raw,bytes(32),None)
    def test_exact_lengths(self):
        for name,old in p.PIN.items():
            fields=[{"name":k,"type":t} for k,t in old["fields"]]
            count=8+sum(32 if t=="pubkey" else 8 for _,t in old["fields"])
            event={"event":name,"payload":bytes(count+8).hex()}
            idl={"types":[{"name":name,"type":{"kind":"struct","fields":fields}}]}
            self.assertEqual(p.examine(idl,[event])[name]["status"],"SCHEMA_DOES_NOT_EXPLAIN_OBSERVED_LAYOUT")
            fields.append({"name":"example_field","type":"u64"})
            self.assertEqual(p.examine(idl,[event])[name]["status"],"LENGTH_AND_PREFIX_MATCH_CANDIDATE")
if __name__=="__main__":unittest.main()
