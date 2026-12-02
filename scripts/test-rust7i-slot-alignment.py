import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("timing",Path(__file__).with_name("rust7i-slot-alignment.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_signed_alignment_and_unique_slots(self):
        self.assertEqual(m.alignment(10,[10000,10001,10001])["signedDistanceOutsideBand"],-9990)
        self.assertTrue(m.alignment(20000,[10000,10001])["outsideBandOver5000"])
        self.assertEqual(m.alignment(10000,[10000,10001,10001])["distinctSlots"],2)
        self.assertEqual(m.alignment(10,[])["status"],"NO_LOCAL_MARKET_REFERENCE")
    def test_reference_bounds_and_hindsight(self):
        market=[(4999,1,1),(5000,2,2),(9999,3,3),(10000,4,4),(15000,5,5),(15001,6,6)]
        r=m.local_reference({"slot":3,"receivedAtMs":10000},market,[x[0] for x in market])
        self.assertEqual(r["before"]["distinctSlots"],2)
        self.assertEqual(r["atOrAfter"]["distinctSlots"],2)
        self.assertEqual(r["combined"]["marketMinSlot"],2)
        self.assertEqual(r["combined"]["marketMaxSlot"],5)
    def test_band_relation(self):
        self.assertEqual(m.band_relation(1,2,3,4),"ENTIRELY_BELOW")
        self.assertEqual(m.band_relation(5,6,3,4),"ENTIRELY_ABOVE")
        self.assertEqual(m.band_relation(1,5,3,4),"EXTENDS_BOTH_DIRECTIONS")
        self.assertEqual(m.band_relation(3,4,3,4),"INSIDE_OBSERVED_MIN_MAX")
    def test_empty_distribution(self):
        self.assertEqual(m.distribution([]),{"count":0})
        self.assertEqual(m.distribution([-100,0,100])["median"],0)
if __name__=="__main__":unittest.main()
