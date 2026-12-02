import unittest
from category4_c14_lifecycle import historical_user_identity,lifecycle,TOKEN22,SYSTEM
def ix(i,program,kind,info):
    return {"outer":i,"index":-1,"ix":{"programId":program,"parsed":{"type":kind,"info":info}}}
def fixture():
    tx={"transaction":{"message":{"accountKeys":[{"pubkey":"userToken","writable":True}]}},
        "meta":{"preBalances":[0],"postBalances":[2000],"preTokenBalances":[],"postTokenBalances":[{"accountIndex":0,"mint":"mint","owner":"user","programId":TOKEN22,"uiTokenAmount":{"amount":"7"}}]}}
    seq=[ix(0,SYSTEM,"createAccountWithSeed",{"newAccount":"userToken","owner":TOKEN22,"lamports":2000}),
         ix(1,TOKEN22,"initializeAccount3",{"account":"userToken","mint":"mint","owner":"user"}),
         ix(2,TOKEN22,"transferChecked",{"source":"vault","destination":"userToken","mint":"mint","tokenAmount":{"amount":"7"}})]
    return tx,seq
class Tests(unittest.TestCase):
    def test_new_noncanonical_user(self):
        tx,seq=fixture()
        self.assertTrue(historical_user_identity(tx,seq,"userToken","mint","user",TOKEN22,(2,0)))
        self.assertFalse(historical_user_identity(tx,seq,"userToken","mint","user",TOKEN22,(0,0)))
        self.assertFalse(historical_user_identity(tx,seq[1:],"userToken","mint","user",TOKEN22,(2,0)))
    def test_missing_pre_lifecycle(self):
        tx,seq=fixture()
        self.assertEqual(lifecycle(tx,seq,"userToken","mint","user")["status"],"EXACT_LIFECYCLE")
        self.assertEqual(lifecycle(tx,seq[1:],"userToken","mint","user")["status"],"LIFECYCLE_UNRESOLVED")
        tx["meta"]["postTokenBalances"][0]["uiTokenAmount"]["amount"]="8"
        self.assertEqual(lifecycle(tx,seq,"userToken","mint","user")["status"],"LIFECYCLE_UNRESOLVED")
if __name__=="__main__":unittest.main()
