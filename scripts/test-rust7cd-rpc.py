#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import tempfile
import unittest
spec=importlib.util.spec_from_file_location("probe",Path(__file__).with_name("rust7cd-rpc.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_identity(self):
        tx={"slot":123,"transaction":{"signatures":["s"]},"meta":{"err":None}}
        self.assertTrue(m.identity(tx,"s",123))
        self.assertFalse(m.identity(tx,"s",124))
        self.assertFalse(m.identity(tx,"other",123))
        tx["meta"]["err"]={"failed":True}
        self.assertFalse(m.identity(tx,"s",123))
    def test_cache(self):
        tx={"slot":123,"transaction":{"signatures":["s"]},"meta":{"err":None}}
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)/"s.json"
            m.cache_write(p,tx,"s",123)
            self.assertEqual(m.cache_read(p,"s",123)["transaction"],tx)
            with self.assertRaises(ValueError):m.cache_read(p,"other",123)
if __name__=="__main__":unittest.main()
