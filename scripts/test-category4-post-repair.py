import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("post",Path(__file__).with_name("category4-post-repair.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_same_slot_unique_native_order(self):
        a={"slot":1,"pre":[100,10],"post":[90,20]};b={"slot":1,"pre":[90,20],"post":[80,30]}
        self.assertEqual(m.order({"base":100,"rawQuote":10},{"base":80,"rawQuote":30},[b,a]),[a,b])
    def test_ambiguous_and_broken_order(self):
        a={"slot":1,"pre":[100,10],"post":[90,20]};b={"slot":1,"pre":[100,10],"post":[80,30]}
        self.assertIsNone(m.order({"base":100,"rawQuote":10},{"base":80,"rawQuote":30},[a,b]))
        self.assertIsNone(m.order({"base":100,"rawQuote":10},{"base":80,"rawQuote":30},[a]))
if __name__=="__main__":unittest.main()
