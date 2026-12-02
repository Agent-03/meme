import importlib.util
import unittest
import base64
from pathlib import Path
spec=importlib.util.spec_from_file_location("swap",Path(__file__).with_name("category4-swap-simulation.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Tests(unittest.TestCase):
    def test_buy_sell_math(self):
        t=[{"market_cap_lamports_threshold":0,"fees":dict(zip(m.g.RATE_KEYS,[20,5,5]))}]
        b=m.economics(1000000,1000000,0,1000000,t,1000,True,m.ZERO)
        self.assertEqual((b["gross"],b["fees"],b["payment"]),(1002,[3,1,0],1006))
        s=m.economics(1000000,1000000,0,1000000,t,1000,False,m.ZERO)
        self.assertEqual((s["gross"],s["fees"],s["payment"]),(999,[2,1,0],996))
        self.assertIsNone(m.economics(1000,1000,0,1000,t,1000,True,m.ZERO))
    def test_issuer_screen(self):
        v={"ownerProgram":m.m.LEGACY,"delegatePresent":False,"closeAuthorityPresent":False,"nativeReservePresent":False,"extensions":[]}
        mint={"ownerProgram":m.m.LEGACY,"mintAuthorityPresent":True,"freezeAuthorityPresent":True,"extensions":[]}
        self.assertFalse(m.account_screen(v,mint,False,False));self.assertTrue(m.account_screen(v,mint,False,True))
        v["extensions"]=[{"type":1,"bytes":100}]
        self.assertFalse(m.account_screen(v,mint,False,True))
    def test_zero_signature_wire(self):
        roles=m.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)}
        k["program"]=m.m.AMM
        b=base64.b64decode(m.wire({"instruction":"buy_v2","roles":k},100,200))
        self.assertEqual(b[:65],bytes([1])+bytes(64));self.assertEqual(b[-16:],(100).to_bytes(8,"little")+(200).to_bytes(8,"little"))
    def test_log_scope_rejects_unbalanced_or_missing(self):
        self.assertIsNone(m.event_from_logs(["Program "+m.m.AMM+" invoke [1]"]))
        self.assertIsNone(m.event_from_logs(["Program "+m.m.AMM+" success"]))
        self.assertIsNone(m.event_from_logs([]))
    def test_candidate_filter_reason(self):
        import json
        row=("key",m.m.b58(bytes([1])*64),10,20,json.dumps({"fields":{"pool":"pool","ix_name":"buy_v2","protocol_fee_recipient":"external"}}),"mint","pool","buy","SOL")
        self.assertEqual(m.candidate(row,19)[1],"AFTER_CURSOR")
        self.assertEqual(m.candidate(row,20)[1],"NON_RETAINED_ROUTE")
    def test_selection_fallback_and_empty_group_diagnostics(self):
        import sqlite3
        from unittest.mock import patch
        db=sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE trade(key,mint,pair,side,receipt_id,price_kind,slot,chain_at,ordinal,quote_symbol);CREATE TABLE event(key,signature,body);")
        pool="pool";mint="mint";sig="sig"
        db.execute("INSERT INTO trade VALUES(?,?,?,?,?,?,?,?,?,?)",("k",mint,pool,"buy",1,"AMM_EXECUTION_PRICE",1,1,0,"SOL"))
        db.execute("INSERT INTO event VALUES(?,?,?)",("k",sig,"{}"))
        v={"pool":pool,"mint":mint,"quoteMint":m.m.SOL,"side":"buy","signature":sig}
        with patch.object(m,"candidate",return_value=(v,None)),patch.object(m.m,"canonical_pool",return_value=pool):
            rows,diag,groups=m.selections(db,[],1)
            self.assertEqual(len(rows),1);self.assertEqual(rows[0]["selectionSource"],"recent")
            self.assertEqual(diag["recent:selected"],1);self.assertEqual(sum(x["selected"] for x in groups),1)
        with patch.object(m,"candidate",return_value=(None,"NON_RETAINED_ROUTE")):
            rows,diag,groups=m.selections(db,[],1)
            self.assertEqual(rows,[]);self.assertEqual(diag["recent:NON_RETAINED_ROUTE"],1)
            self.assertEqual(sum(x["selected"] for x in groups),0)
        db.close()
    def event_fixture(self,name="BuyEvent",ix="buy_v2"):
        import json
        schema=m.EVENTS[name];payload=bytes(schema["discriminator"]);fields={}
        pool=m.m.b58(bytes([7])*32)
        for k,ty in schema["fields"]:
            if ty=="pubkey":
                val=pool if k=="pool" else m.ZERO
                payload+=m.n.decode(val)
            elif ty=="string":
                val=ix;raw=val.encode();payload+=len(raw).to_bytes(4,"little")+raw
            elif ty=="bool":val=False;payload+=bytes(1)
            else:
                val=0;payload+=bytes(int(ty[1:])//8)
                if ty in ("u64","i64","i128"):val="0"
            fields[k]=val
        return pool,payload,fields
    def test_opaque_tail_exact_rust_lengths(self):
        for name,ix in (("BuyEvent","buy_v2"),("BuyEvent","buy_exact_quote_in_v2"),("SellEvent","")):
            _,payload,_=self.event_fixture(name,ix)
            self.assertIsNotNone(m.load_event(payload))
            parsed=m.load_event(payload+bytes(range(8)))
            self.assertIsNotNone(parsed)
            self.assertEqual(parsed[2]["layout"],m.OPAQUE_LAYOUT)
            self.assertEqual(parsed[2]["opaqueTailHex"],bytes(range(8)).hex())
            self.assertIsNone(m.load_event(payload+b"x"))
            self.assertIsNone(m.load_event(payload+bytes(9)))
        _,payload,_=self.event_fixture("BuyEvent","weird")
        self.assertIsNone(m.load_event(payload+bytes(8)))
    def test_candidate_requires_full_projected_payload_parity(self):
        import json
        pool,payload,f=self.event_fixture()
        b={"name":"BuyEvent","program":"pumpswap","schemaBlob":m.EVENT_BLOB,"payload":(payload+bytes(8)).hex(),"fields":f,"layout":m.OPAQUE_LAYOUT,"opaqueTailHex":bytes(8).hex()}
        sig=m.m.b58(bytes([1])*64);mint=m.m.b58(bytes([2])*32)
        def check():return m.candidate(("key",sig,10,20,json.dumps(b),mint,pool,"buy","SOL"),20)
        self.assertIsNotNone(check()[0])
        b["opaqueTailHex"]="01"*8
        self.assertEqual(check()[1],"PROJECTED_LAYOUT_MISMATCH")
        b["opaqueTailHex"]=bytes(8).hex();f["lp_fee"]="1"
        self.assertEqual(check()[1],"PAYLOAD_FIELDS_MISMATCH")
    def test_native_cpi_event_and_log_agreement(self):
        _,payload,_=self.event_fixture()
        roles=m.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)};k["program"]=m.m.AMM
        t={"instruction":"buy_v2","roles":k};keys,_=m.message_keys(t)
        logs=["Program "+m.m.AMM+" invoke [1]","Program "+m.m.AMM+" success"]
        ix={"programIdIndex":keys.index(m.m.AMM),"data":m.m.b58(m.n.CPI+payload),"stackHeight":2}
        v={"logs":logs,"innerInstructions":[{"index":0,"instructions":[ix]}]}
        self.assertEqual(m.simulation_event(t,v)[1],"DIRECT_CPI")
        logs.insert(1,"Program data: "+base64.b64encode(payload).decode())
        self.assertEqual(m.simulation_event(t,v)[1],"DIRECT_CPI_AND_LOG")
        ix["stackHeight"]=3
        self.assertIsNone(m.simulation_event(t,v))
        ix["stackHeight"]=2;logs[1]="Program data: "+base64.b64encode(payload[:-1]+b"\x01").decode()
        self.assertIsNone(m.simulation_event(t,v))
    def test_buyback_recipient_is_configured_wallet_ata(self):
        import copy
        owner=m.m.b58(bytes([9])*32)
        wallets=[owner]+[m.m.b58(bytes([i])*32) for i in range(10,17)]
        key=m.m.pda(m.ATA_PROGRAM,m.n.decode(owner),m.n.decode(m.m.LEGACY),m.n.decode(m.m.USDC))
        raw=bytearray(165);raw[:32]=m.n.decode(m.m.USDC);raw[32:64]=m.n.decode(owner)
        raw[64:72]=(100).to_bytes(8,"little");raw[108]=1
        account={"owner":m.m.LEGACY,"data":[base64.b64encode(raw).decode(),"base64"]}
        self.assertEqual(m.recipient_account(key,account,m.m.USDC,m.m.LEGACY,wallets)["amountRaw"],"100")
        with self.assertRaises(ValueError):m.recipient_account(owner,account,m.m.USDC,m.m.LEGACY,wallets)
        with self.assertRaises(ValueError):m.recipient_account(key,account,m.m.USDC,m.m.LEGACY,[m.ZERO]*8)
        with self.assertRaises(ValueError):m.recipient_account(key,account,m.m.SOL,m.m.LEGACY,wallets)
        raw[108]=2;frozen=copy.deepcopy(account);frozen["data"][0]=base64.b64encode(raw).decode()
        with self.assertRaises(ValueError):m.recipient_account(key,frozen,m.m.USDC,m.m.LEGACY,wallets)
    def test_post_account_request_subset(self):
        roles=m.SCHEMA["instructions"]["buy_v2"]["accounts"]
        k={r["name"]:m.m.b58(bytes([i+1])*32) for i,r in enumerate(roles)};k["program"]=m.m.AMM
        t={"instruction":"buy_v2","roles":k}
        keys=m.post_keys(t);message,_=m.message_keys(t)
        self.assertEqual(len(keys),10);self.assertTrue(set(keys)<=set(message));self.assertNotIn(m.m.FEE,keys)
        req=m.simulation_request("unsigned",keys,10,1)
        self.assertEqual(req["params"][1]["accounts"]["addresses"],keys)
        self.assertFalse(req["params"][1]["sigVerify"]);self.assertTrue(req["params"][1]["replaceRecentBlockhash"])
        self.assertNotIn("accounts",m.simulation_request("unsigned",[],10,2)["params"][1])
    def test_error_diagnostic_redacts_secrets(self):
        e=m.rpc_error({"code":-32602,"message":"bad key SECRET and message WIRE"},"SECRET","WIRE")
        self.assertEqual(e["code"],-32602)
        self.assertNotIn("SECRET",e["message"]);self.assertNotIn("WIRE",e["message"])
if __name__=="__main__":unittest.main()
