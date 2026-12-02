import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("holdout",Path(__file__).with_name("rust7i-liability-holdout.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def setUp(self):
        self.p={"receipt":10,"at":100};self.c={"receipt":20,"at":200}
        self.s={"markerTimeline":[],"silence":[],"firstWssReceiveMs":50,"lastWssReceiveMs":250}
    def test_marker_by_receipt_or_time(self):
        self.assertEqual(m.continuity(self.p,self.c,self.s|{"markerTimeline":[{"receipt":15,"at":300}]}),"MARKER_BOUNDARY")
        self.assertEqual(m.continuity(self.p,self.c,self.s|{"markerTimeline":[{"receipt":30,"at":150}]}),"MARKER_BOUNDARY")
    def test_silence_and_edge(self):
        self.assertEqual(m.continuity(self.p,self.c,self.s|{"silence":[[150,220]]}),"RETAINED_FEED_SILENCE")
        self.assertEqual(m.continuity(self.p,self.c,self.s|{"firstWssReceiveMs":101}),"TIMING_REFERENCE_EDGE")
        self.assertIsNone(m.continuity(self.p,self.c,self.s))
    def test_receive_order(self):
        self.assertEqual(m.continuity(self.c,self.p,self.s),"RECEIVE_ORDER")
    def test_sweep_scope_required(self):
        e={"receiptIds":[1],"fields":{"bucket":0},"payload":"abc"}
        self.assertFalse(m.attributed_roles(e,{1:{"scopeLogs":None}}))
        self.assertFalse(m.attributed_roles(e|{"fields":{"bucket":9}},{}))
if __name__=="__main__":unittest.main()
