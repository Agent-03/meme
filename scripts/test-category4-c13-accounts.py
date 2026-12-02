import unittest
from category4_c13_accounts import token_identity
class Tests(unittest.TestCase):
    def test_non_ata_native_identity(self):
        program="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        balance={"accountIndex":0,"mint":"mint","owner":"owner","programId":program,"uiTokenAmount":{"amount":"0"}}
        tx={"transaction":{"message":{"accountKeys":[{"pubkey":"account","writable":True}]}},"meta":{"preTokenBalances":[balance.copy()],"postTokenBalances":[balance.copy()]}}
        self.assertTrue(token_identity(tx,"account","mint","owner",program))
        self.assertFalse(token_identity(tx,"account","mint","other",program))
        tx["meta"]["postTokenBalances"][0]["programId"]="other"
        self.assertFalse(token_identity(tx,"account","mint","owner",program))
        tx["meta"]["postTokenBalances"]=[]
        self.assertFalse(token_identity(tx,"account","mint","owner",program))
if __name__=="__main__":unittest.main()
