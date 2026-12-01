#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7cd-qualified-native.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_identity_required(self):
        self.assertFalse(m.multi_inspect({"signature":"s","slot":1},{"slot":2})["scopeVerified"])
    def test_missing_inner_instructions(self):
        w={"signature":"s","slot":1}
        tx={"slot":1,"transaction":{"signatures":["s"],"message":{"instructions":[]}},"meta":{"err":None}}
        self.assertEqual(m.multi_inspect(w,tx)["status"],"INNER_INSTRUCTIONS_UNAVAILABLE")
    def test_missing_event(self):
        w={"signature":"s","slot":1,"nativeEventPayload":"ab"}
        tx={"slot":1,"transaction":{"signatures":["s"],"message":{"instructions":[]}},"meta":{"err":None,"innerInstructions":[]}}
        self.assertEqual(m.multi_inspect(w,tx)["status"],"EVENT_OCCURRENCE_UNVERIFIED")
if __name__=="__main__":unittest.main()
