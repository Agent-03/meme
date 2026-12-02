//! Research-only same-response pool/vault account witness. No production state updates.
use crate::token_identity as ident;
use base64::{engine::general_purpose::STANDARD,Engine as _};
use serde_json::{json,Value};
pub fn pool_witness(record:&Value)->Option<Value>{
    if record["type"]!="rust_token_account_recovery"||record["kind"]!="vaults"{return None;}
    let address=record["key"].as_str()?;
    let slot=record["slot"].as_u64()?;
    if record["result"]["context"]["slot"].as_u64()!=Some(slot){return Some(json!({"status":"CONTEXT_SLOT_MISMATCH"}));}
    let accounts=record["result"]["value"].as_array()?;
    let addresses=record["addresses"].as_array()?;
    if accounts.len()!=3||addresses.len()!=3||addresses[0].as_str()!=Some(address){return Some(json!({"status":"ACCOUNT_SET_MISMATCH"}));}
    let Some(p)=ident::pool_account(address,&accounts[0])else{return Some(json!({"status":"POOL_IDENTITY_UNVERIFIED"}));};
    if addresses[1].as_str()!=Some(&p.base_vault)||addresses[2].as_str()!=Some(&p.quote_vault){return Some(json!({"status":"VAULT_ADDRESS_MISMATCH"}));}
    let (Some(b),Some(q))=(ident::vault_amount(&accounts[1],&p.mint,address),ident::vault_amount(&accounts[2],&p.quote,address))else{return Some(json!({"status":"VAULT_IDENTITY_UNVERIFIED"}));};
    let encoded=accounts[0]["data"][0].as_str()?;
    if encoded.len()>22000{return Some(json!({"status":"POOL_SIZE_LIMIT"}));}
    let bytes=STANDARD.decode(encoded).ok()?;
    let decoded=match meme_decoder::fee_research::decode_pool(&bytes){
        Ok(v)=>v,Err(e)=>return Some(json!({"status":"PINNED_POOL_LAYOUT_UNAVAILABLE","pool":address,"slot":slot,"accountBytes":bytes.len(),"decodeError":format!("{e:?}")}))
    };
    let f=&decoded["fields"];
    if f["base_mint"]!=p.mint||f["quote_mint"]!=p.quote||f["pool_base_token_account"]!=p.base_vault||f["pool_quote_token_account"]!=p.quote_vault{
        return Some(json!({"status":"DECODED_IDENTITY_MISMATCH"}));
    }
    let protocol=f["protocol_fees"].as_str()?.parse::<u64>().ok()?;
    let creator=f["creator_fees"].as_str()?.parse::<u64>().ok()?;
    let candidate=protocol.checked_add(creator).and_then(|x|q.checked_sub(x));
    Some(json!({"status":"PINNED_POOL_COUNTER_CANDIDATE","pool":address,"mint":p.mint,"quoteMint":p.quote,"slot":slot,
        "receivedAtMs":record["at"],"rawBaseVault":b.to_string(),"rawQuoteVault":q.to_string(),"baseVault":p.base_vault,"quoteVault":p.quote_vault,
        "baseTokenProgram":accounts[1]["owner"],"quoteTokenProgram":accounts[2]["owner"],
        "protocolCounterRaw":protocol.to_string(),"creatorCounterRaw":creator.to_string(),"bothCountersWithinRawQuote":candidate.is_some(),
        "rawLessBothCountersHypothesis":candidate.map(|x|x.to_string()),"poolLayout":decoded,
        "sameRpcResponseContext":true,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"executionReady":false}))
}
