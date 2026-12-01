#!/usr/bin/env python3
"""Control fixtures only; no simulated market research."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
spec=importlib.util.spec_from_file_location("final_runner",Path(__file__).with_name("rust6r-final.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class RunnerTests(unittest.TestCase):
    def test_scheduler_telemetry(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"engine.log"
            path.write_text("unrelated log\nINFO RUST.6R metadata preference only preferred_cycles=1 fallback_cycles=0 changed_cycles=1 cooled_selected=1 normal_selected=1 mixed_cycles=1 active=true\nINFO RUST.6R metadata preference only preferred_cycles=1 fallback_cycles=2 changed_cycles=1 cooled_selected=1 normal_selected=1 mixed_cycles=1 active=false\n")
            rows=m.telemetry(path)
            self.assertEqual(len(rows),2)
            self.assertTrue(rows[0]["active"])
            self.assertFalse(rows[1]["active"])
            self.assertEqual(rows[1]["fallback_cycles"],2)
    def test_atomic_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"summary.json"
            m.write(path,{"passed":False})
            m.write(path,{"passed":True})
            self.assertEqual(m.load(path),{"passed":True})
if __name__=="__main__":unittest.main()
