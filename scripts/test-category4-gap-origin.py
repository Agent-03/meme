import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("origin",Path(__file__).with_name("category4-gap-origin.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_classification(self):
        self.assertEqual(m.classify([]),"NO_SIGNATURE_RECEIPT_IN_FROZEN_SPAN")
        self.assertEqual(m.classify([{"currentDecoderTargetPresent":True}]),"DECODABLE_RECEIPT_PROJECTION_INVESTIGATION")
        self.assertEqual(m.classify([{"currentDecoderTargetPresent":False,"cpiPayloadPresent":True}]),"RAW_PAYLOAD_PRESENT_DECODER_OR_RETENTION_GATE")
        self.assertEqual(m.classify([{"currentDecoderTargetPresent":False,"cpiPayloadPresent":False,"logPayloadPresent":False,"explicitTruncation":True}]),"TRUNCATED_OR_INCOMPLETE_RECEIPT_NO_TARGET_PAYLOAD")
    def test_payload_exact(self):
        self.assertTrue(m.log_payload(["Program data: AQI="],"0102"))
        self.assertFalse(m.log_payload(["Program data: AQI="],"0103"))
if __name__=="__main__":unittest.main()
