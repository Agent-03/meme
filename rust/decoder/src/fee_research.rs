//! Offline-only PumpSwap fee and pool-layout evidence. Not admitted to live market projection.
use super::*;
#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct ResearchSchema { source_blob:String, events:Schemas, pool:Schema }
fn schema()->&'static ResearchSchema{
    static R:OnceLock<ResearchSchema>=OnceLock::new();
    R.get_or_init(||serde_json::from_str(include_str!("../fee-research-schema.json")).expect("pinned fee research schema"))
}
fn fee_admit(program:Program,bytes:&[u8],report:&mut DecodeReport)->Option<NativeEvent>{
    if program!=Program::Pumpswap{return None;}
    let s=schema();
    let (name,layout)=s.events.iter().find(|(_,v)|v.discriminator.is_some_and(|d|bytes.starts_with(&d)))?;
    let result=(||{
        if bytes.len()>MAX_EVENT{return Err(DecodeError::Size);}
        let mut reader=Reader{bytes,pos:8};
        let fields=reader.fields(&layout.fields,&s.events,0)?;
        if reader.pos!=bytes.len(){return Err(DecodeError::Trailing);}
        Ok(NativeEvent{program,name:name.clone(),fields,schema_blob:s.source_blob.clone(),payload:hex::encode(bytes),layout:None,opaque_tail_hex:None})
    })();
    match result{
        Ok(event)=>Some(event),
        Err(e)=>{report.rejected+=1;if report.unknown.len()<16{report.unknown.push(Unknown{program,payload:hex::encode(bytes),reason:e.label()});}None}
    }
}
pub fn decode_receipt(record:&Value)->Option<DecodeReport>{
    match record["type"].as_str(){
        Some("program_log") if record["observedSuccess"].as_bool()==Some(true)&&record.get("err").is_some_and(Value::is_null)&&record["logRetention"].as_str()==Some("FULL")=>
            Some(decode_logs_with(record["logs"].as_array()?.iter().filter_map(Value::as_str),fee_admit)),
        Some("transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction")=>{
            let tx=record.get("rawTransaction")?;
            if !tx["meta"].get("err").is_some_and(Value::is_null){return None;}
            Some(decode_transaction_with(tx,fee_admit))
        }
        _=>None
    }
}
/// Strict pinned prefix and exact length or zero padding. Padding is labeled, not a deployed-layout proof.
pub fn decode_pool(bytes:&[u8])->Result<Value,DecodeError>{
    let s=schema();
    if !(8..=MAX_EVENT).contains(&bytes.len()){return Err(DecodeError::Size);}
    if !s.pool.discriminator.is_some_and(|d|bytes.starts_with(&d)){return Err(DecodeError::Discriminator);}
    let mut reader=Reader{bytes,pos:8};
    let fields=reader.fields(&s.pool.fields,&s.events,0)?;
    let tail=&bytes[reader.pos..];
    if tail.iter().any(|b|*b!=0){return Err(DecodeError::Trailing);}
    Ok(serde_json::json!({"schemaBlob":s.source_blob,"fields":fields,"accountBytes":bytes.len(),
        "decodedBytes":reader.pos,"zeroPaddingBytes":tail.len(),"layout":if tail.is_empty(){"EXACT_PINNED_LENGTH"}else{"PINNED_PREFIX_ZERO_PADDING_CANDIDATE"},
        "deployedLayoutVerified":false}))
}
#[cfg(test)]
mod tests{
    use super::*;
    use serde_json::json;
    fn fixture(s:&Schema)->Vec<u8>{
        fn emit(t:&FieldType,out:&mut Vec<u8>){
            match t{
                FieldType::Primitive(p)=>match p.as_str(){
                    "pubkey"=>out.extend([1;32]),"bool"|"u8"=>out.push(0),"u16"=>out.extend(0u16.to_le_bytes()),
                    "u64"=>out.extend(123u64.to_le_bytes()),"i64"=>out.extend(1i64.to_le_bytes()),"i128"=>out.extend((-123i128).to_le_bytes()),
                    _=>panic!("unsupported fixture primitive")},
                FieldType::Array{array:(t,n)}=>{for _ in 0..*n{emit(t,out);}},
                _=>panic!("unsupported fixture layout")
            }
        }
        let mut out=s.discriminator.unwrap().to_vec();for (_,t) in &s.fields{emit(t,&mut out);}out
    }
    #[test]fn all_fee_layouts_strict(){
        for (name,s) in &schema().events{
            let mut b=fixture(s);let mut r=DecodeReport::default();
            assert_eq!(fee_admit(Program::Pumpswap,&b,&mut r).unwrap().name,*name);
            assert!(fee_admit(Program::Pumpfun,&b,&mut r).is_none());
            b.push(0);assert!(fee_admit(Program::Pumpswap,&b,&mut r).is_none());assert_eq!(r.rejected,1);
        }
    }
    #[test]fn pool_fields_and_padding(){
        let mut b=fixture(&schema().pool);let v=decode_pool(&b).unwrap();
        assert_eq!(v["fields"]["protocol_fees"],"123");assert_eq!(v["fields"]["creator_fees"],"123");
        assert_eq!(v["fields"]["virtual_quote_reserves"],"-123");
        b.push(0);assert_eq!(decode_pool(&b).unwrap()["zeroPaddingBytes"],1);
        b.push(1);assert_eq!(decode_pool(&b),Err(DecodeError::Trailing));
    }
    #[test]fn successful_scoped_logs_only(){
        let b=fixture(&schema().events["SweepPoolFeeEvent"]);
        let logs=vec![format!("Program {PUMPSWAP} invoke [1]"),format!("Program data: {}",STANDARD.encode(b)),format!("Program {PUMPSWAP} success")];
        let mut record=json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL","logs":logs});
        assert_eq!(decode_receipt(&record).unwrap().events.len(),1);
        assert!(super::super::decode_receipt(&record).unwrap().events.is_empty());
        record["observedSuccess"]=false.into();assert!(decode_receipt(&record).is_none());
    }
}

// Separate LP research admission; existing fee and live market reports are unchanged.
fn lp_schemas()->&'static Schemas{
    static R:OnceLock<Schemas>=OnceLock::new();
    R.get_or_init(||serde_json::from_str(include_str!("../lp-research-schema.json")).expect("pinned LP schema"))
}
fn lp_admit(program:Program,bytes:&[u8],report:&mut DecodeReport)->Option<NativeEvent>{
    if program!=Program::Pumpswap{return None;}
    let defs=lp_schemas();
    let (name,layout)=defs.iter().find(|(_,v)|v.discriminator.is_some_and(|d|bytes.starts_with(&d)))?;
    let result=(||{
        if bytes.len()>MAX_EVENT{return Err(DecodeError::Size);}
        let mut reader=Reader{bytes,pos:8};
        let fields=reader.fields(&layout.fields,defs,0)?;
        if reader.pos!=bytes.len(){return Err(DecodeError::Trailing);}
        Ok(NativeEvent{program,name:name.clone(),fields,schema_blob:schema().source_blob.clone(),payload:hex::encode(bytes),layout:None,opaque_tail_hex:None})
    })();
    match result{
        Ok(e)=>Some(e),
        Err(e)=>{report.rejected+=1;if report.unknown.len()<16{report.unknown.push(Unknown{program,payload:hex::encode(bytes),reason:e.label()});}None}
    }
}
pub fn decode_lp_receipt(record:&Value)->Option<DecodeReport>{
    match record["type"].as_str(){
        Some("program_log") if record["observedSuccess"].as_bool()==Some(true)&&record.get("err").is_some_and(Value::is_null)&&record["logRetention"].as_str()==Some("FULL")=>
            Some(decode_logs_with(record["logs"].as_array()?.iter().filter_map(Value::as_str),lp_admit)),
        Some("transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction")=>{
            let tx=record.get("rawTransaction")?;
            if !tx["meta"].get("err").is_some_and(Value::is_null){return None;}
            Some(decode_transaction_with(tx,lp_admit))
        }
        _=>None
    }
}
#[cfg(test)]
mod lp_tests{
    use super::*;
    #[test]fn strict_lp_layouts(){
        for (name,s) in lp_schemas(){
            let mut b=s.discriminator.unwrap().to_vec();
            for (_,ty) in &s.fields{
                match ty{
                    FieldType::Primitive(p) if p=="pubkey"=>b.extend([1;32]),
                    FieldType::Primitive(p) if p=="u64"||p=="i64"=>b.extend(123u64.to_le_bytes()),
                    _=>panic!("unexpected LP field")
                }
            }
            let mut r=DecodeReport::default();
            let e=lp_admit(Program::Pumpswap,&b,&mut r).unwrap();
            assert_eq!(&e.name,name);
            assert!(lp_admit(Program::Pumpfun,&b,&mut r).is_none());
            assert!(decode_native_event(Program::Pumpswap,&b).is_err());
            b.push(0);
            assert!(lp_admit(Program::Pumpswap,&b,&mut r).is_none());
            assert_eq!(r.rejected,1);
        }
    }
}
