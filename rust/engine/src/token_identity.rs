//! Pinned native account identity and restricted content-addressed metadata.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use curve25519_dalek::edwards::CompressedEdwardsY;
use meme_decoder::{PUMPFUN,PUMPSWAP};
use serde_json::Value;
use sha2::{Digest,Sha256};

pub const ZERO:&str="11111111111111111111111111111111";
pub const SOL:&str="So11111111111111111111111111111111111111112";
pub const USDC:&str="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const META:&str="metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const SPL:&str="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SPL22:&str="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub fn key(s:&str)->Option<[u8;32]> {
    if s.len()>44 {return None;}
    bs58::decode(s).into_vec().ok()?.try_into().ok()
}
pub fn quote(s:&str)->Option<(&'static str,u32)>{
    match s {ZERO|SOL=>Some(("SOL",9)),USDC=>Some(("USDC",6)),_=>None}
}
pub fn same_quote(a:&str,b:&str)->bool {a==b || matches!((quote(a),quote(b)),(Some(("SOL",9)),Some(("SOL",9))))}
fn pda(program:&str,seeds:&[&[u8]])->Option<String>{
    let program=key(program)?;
    for bump in (0..=255_u8).rev(){
        let mut h=Sha256::new();for s in seeds{if s.len()>32{return None;}h.update(s);}
        h.update([bump]);h.update(program);h.update(b"ProgramDerivedAddress");
        let bytes:[u8;32]=h.finalize().into();
        if CompressedEdwardsY(bytes).decompress().is_none(){return Some(bs58::encode(bytes).into_string());}
    }
    None
}
pub fn curve(mint:&str)->Option<String>{pda(PUMPFUN,&[b"bonding-curve",&key(mint)?])}
pub fn metadata(mint:&str)->Option<String>{pda(META,&[b"metadata",&key(META)?,&key(mint)?])}
fn authority(mint:&str)->Option<String>{pda(PUMPFUN,&[b"pool-authority",&key(mint)?])}
pub fn canonical_pool(mint:&str,q:&str)->Option<String>{
    pda(PUMPSWAP,&[b"pool",&[0,0],&key(&authority(mint)?)?,&key(mint)?,&key(if q==ZERO{SOL}else{q})?])
}
fn account(a:&Value,owner:&str)->Option<Vec<u8>>{
    if a["owner"].as_str()?!=owner||a["data"][1].as_str()? != "base64"{return None;}
    let b=a["data"][0].as_str()?;if b.len()>280_000{return None;}STANDARD.decode(b).ok()
}
fn disc(b:&[u8],name:&str)->bool{b.get(..8)==Some(&Sha256::digest(format!("account:{name}"))[..8])}
fn pubkey(b:&[u8],i:usize)->Option<String>{Some(bs58::encode(b.get(i..i+32)?).into_string())}
fn num(b:&[u8],i:usize)->Option<u64>{Some(u64::from_le_bytes(b.get(i..i+8)?.try_into().ok()?))}
#[derive(Debug)]
pub struct Identity {
    pub mint:String,pub curve:String,pub creator:Option<String>,pub quote:String,
    pub supply:Option<u64>,pub mint_supply:u64,pub complete:bool,pub name:Option<String>,pub symbol:Option<String>,pub uri:Option<String>,
}
fn strings(b:&[u8],mut at:usize)->Option<[String;3]>{
    let mut out=Vec::new();
    for _ in 0..3 {
        let n=u32::from_le_bytes(b.get(at..at+4)?.try_into().ok()?) as usize;at+=4;
        if n>1024{return None;}out.push(std::str::from_utf8(b.get(at..at+n)?).ok()?.trim_matches('\0').trim().to_owned());at+=n;
    }
    out.try_into().ok()
}
fn token22_metadata(b:&[u8],mint:&str)->Option<[String;3]>{
    if b.get(165)!=Some(&1){return None;}
    let mut off=166;
    while off+4<=b.len(){
        let ty=u16::from_le_bytes(b[off..off+2].try_into().ok()?);
        let n=u16::from_le_bytes(b[off+2..off+4].try_into().ok()?) as usize;off+=4;
        if n==0||off+n>b.len(){break;}
        let part=&b[off..off+n];
        if ty==19&&pubkey(part,32).as_deref()==Some(mint){return strings(part,64);}
        off+=n;
    }
    None
}
pub fn decode_identity(mint:&str,accounts:&[Value],quote_witness:Option<&str>)->Option<Identity>{
    if accounts.len()!=3{return None;}
    let owner=accounts[0]["owner"].as_str()?;
    if owner!=SPL&&owner!=SPL22{return None;}
    let m=account(&accounts[0],owner)?;
    if m.len()<82||m[44]!=6||m[45]!=1{return None;}
    let b=account(&accounts[1],PUMPFUN)?;
    // Historical layouts require corroboration from a native event or canonical pool.
    if b.len()<49||!disc(&b,"BondingCurve")||b[48]>1{return None;}
    let q=if b.len()>=115{pubkey(&b,83)?}else{quote_witness.filter(|q|key(q).is_some())?.to_owned()};
    if quote_witness.is_some_and(|w|!same_quote(w,&q)){return None;}
    let supply=num(&b,40)?;if supply==0{return None;}
    let meta=if owner==SPL22{token22_metadata(&m,mint)}else{None}.or_else(||{
        let a=account(&accounts[2],META)?;
        if a.first()!=Some(&4)||pubkey(&a,33).as_deref()!=Some(mint){return None;}
        strings(&a,65)
    });
    let [name,symbol,uri]=meta.map(|v|v.map(|s|if s.is_empty(){None}else{Some(s)})).unwrap_or([None,None,None]);
    Some(Identity{mint:mint.to_owned(),curve:curve(mint)?,creator:pubkey(&b,49),quote:q,
        supply:Some(supply),mint_supply:num(&m,36)?,complete:b[48]==1,name,symbol,uri})
}
// A closed curve can be recovered only when canonical pool evidence already binds
// the mint and quote. Never invent a launch supply or creator.
pub fn decode_migrated_identity(mint:&str,accounts:&[Value],q:&str)->Option<Identity>{
    if accounts.len()!=3||!accounts[1].is_null()||key(q).is_none(){return None;}
    let owner=accounts[0]["owner"].as_str()?;if owner!=SPL&&owner!=SPL22{return None;}
    let m=account(&accounts[0],owner)?;if m.len()<82||m[44]!=6||m[45]!=1{return None;}
    let meta=if owner==SPL22{token22_metadata(&m,mint)}else{None}.or_else(||{
        let a=account(&accounts[2],META)?;if a.first()!=Some(&4)||pubkey(&a,33).as_deref()!=Some(mint){return None;}strings(&a,65)
    });
    let [name,symbol,uri]=meta.map(|v|v.map(|s|if s.is_empty(){None}else{Some(s)})).unwrap_or([None,None,None]);
    Some(Identity{mint:mint.to_owned(),curve:curve(mint)?,creator:None,quote:q.to_owned(),supply:None,
        mint_supply:num(&m,36)?,complete:true,name,symbol,uri})
}
pub struct PoolAccount { pub mint:String,pub quote:String,pub base_vault:String,pub quote_vault:String }
pub fn pool_account(address:&str,a:&Value)->Option<PoolAccount>{
    let b=account(a,PUMPSWAP)?;
    if b.len()<211||!disc(&b,"Pool")||b[9..11]!=[0,0]{return None;}
    let mint=pubkey(&b,43)?;let q=pubkey(&b,75)?;
    if pubkey(&b,11)?!=authority(&mint)?||canonical_pool(&mint,&q).as_deref()!=Some(address){return None;}
    Some(PoolAccount{mint,quote:q,base_vault:pubkey(&b,139)?,quote_vault:pubkey(&b,171)?})
}
/// Distinguish a verified different PumpSwap PDA from malformed, missing,
/// or unrecognized account data. This does not broaden the trading universe.
pub fn pool_scope_reason(address:&str,a:&Value)->&'static str{
    let Some(b)=account(a,PUMPSWAP)else{return "POOL_ACCOUNT_UNVERIFIED";};
    if b.len()<211||!disc(&b,"Pool"){return "POOL_ACCOUNT_UNVERIFIED";}
    let (Some(creator),Some(mint),Some(q))=(pubkey(&b,11),pubkey(&b,43),pubkey(&b,75))else{return "POOL_ACCOUNT_UNVERIFIED";};
    let (Some(c),Some(m),Some(quote_key))=(key(&creator),key(&mint),key(&q))else{return "POOL_ACCOUNT_UNVERIFIED";};
    let derived=pda(PUMPSWAP,&[b"pool",&b[9..11],&c,&m,&quote_key]);
    if derived.as_deref()!=Some(address){return "POOL_ACCOUNT_UNVERIFIED";}
    if canonical_pool(&mint,&q).as_deref()!=Some(address){"POOL_OUTSIDE_CANONICAL_SCOPE"}else{"POOL_ACCOUNT_UNVERIFIED"}
}
pub fn decode_pool(address:&str,a:&Value)->Option<(String,String)>{let p=pool_account(address,a)?;Some((p.mint,p.quote))}
pub fn vault_amount(a:&Value,mint:&str,pool:&str)->Option<u64>{
    let owner=a["owner"].as_str()?;if owner!=SPL&&owner!=SPL22{return None;}
    let b=account(a,owner)?;
    if b.len()<165||b[108]!=1||pubkey(&b,0).as_deref()!=Some(mint)||pubkey(&b,32).as_deref()!=Some(pool){return None;}
    num(&b,64)
}
// No arbitrary hosts, path traversal, user credentials, redirects, or local URLs.
// Canonicalize content-addressed IPFS to three fixed HTTPS gateways.
pub fn metadata_urls(input:&str)->Vec<String>{
    let s=input.trim();
    if s.len()>1024{return vec![];}
    let path=if let Some(p)=s.strip_prefix("ipfs://"){p.strip_prefix("ipfs/").unwrap_or(p).to_owned()}
    else if let Some(p)=s.strip_prefix("ar://"){
        if p.len()==43&&p.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-'){return vec![format!("https://arweave.net/{p}")];}return vec![];
    }
    else if let Ok(u)=reqwest::Url::parse(s){
        if u.scheme()!="https"||!u.username().is_empty()||u.password().is_some()||u.port().is_some()||u.query().is_some()||u.fragment().is_some(){return vec![];}
        let host=u.host_str().unwrap_or("");
        if ["j7m.io","meta.uxento.io","cdn.tokencdn.xyz","gateway.irys.xyz","turbo-gateway.com"].contains(&host)&&u.path().len()>1&&u.path().len()<=512{return vec![u.to_string()];}
        if host=="arweave.net"&&u.path().trim_start_matches('/').len()==43&&u.path().trim_start_matches('/').bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-'){return vec![u.to_string()];}
        if let Some((cid,domain))=host.split_once(".ipfs."){
            if !["dweb.link","ipfs.io","w3s.link","nftstorage.link","inbrowser.link"].contains(&domain){return vec![];}
            format!("{cid}{}",if u.path()=="/"{""}else{u.path()})
        }else{
            if !["ipfs.io","dweb.link","gateway.pinata.cloud","ipfs.filebase.io","pump.mypinata.cloud","cloudflare-ipfs.com","w3s.link","nftstorage.link"].contains(&host)
                && !host.ends_with(".mypinata.cloud"){return vec![];}
            let Some(p)=u.path().strip_prefix("/ipfs/") else{return vec![];};p.to_owned()
        }
    }else{s.to_owned()};
    let mut parts=path.split('/');
    let cid=parts.next().unwrap_or("");
    if !(40..=110).contains(&cid.len())||!cid.bytes().all(|b|b.is_ascii_alphanumeric()){return vec![];}
    if parts.any(|p|p.is_empty()||p=="."||p==".."||!p.bytes().all(|b|b.is_ascii_alphanumeric()||b"._~-".contains(&b))){return vec![];}
    ["pump.mypinata.cloud","ipfs.io","gateway.pinata.cloud","dweb.link","ipfs.filebase.io"].iter().map(|h|format!("https://{h}/ipfs/{path}")).collect()
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn quote_and_pda(){assert_eq!(quote(ZERO),Some(("SOL",9)));assert!(quote("other").is_none());assert!(curve(SOL).and_then(|p|key(&p)).is_some());assert_eq!(canonical_pool(SOL,ZERO),canonical_pool(SOL,SOL));}
    #[test]fn noncanonical_pool_scope_requires_verified_pda(){
        let creator=[7_u8;32];let mint=[8_u8;32];let q=key(SOL).unwrap();let index=[1_u8,0];
        let address=pda(PUMPSWAP,&[b"pool",&index,&creator,&mint,&q]).unwrap();
        let mut b=vec![0_u8;211];b[..8].copy_from_slice(&Sha256::digest(b"account:Pool")[..8]);
        b[9..11].copy_from_slice(&index);b[11..43].copy_from_slice(&creator);b[43..75].copy_from_slice(&mint);b[75..107].copy_from_slice(&q);
        let a=serde_json::json!({"owner":PUMPSWAP,"data":[STANDARD.encode(&b),"base64"]});
        assert_eq!(pool_scope_reason(&address,&a),"POOL_OUTSIDE_CANONICAL_SCOPE");
        assert_eq!(pool_scope_reason(SOL,&a),"POOL_ACCOUNT_UNVERIFIED");
        assert_eq!(pool_scope_reason(&address,&Value::Null),"POOL_ACCOUNT_UNVERIFIED");
        assert!(pool_account(&address,&a).is_none());
    }
    #[test]fn vault_requires_owner_mint_and_authority(){
        let mint=bs58::encode([4_u8;32]).into_string();let pool=bs58::encode([5_u8;32]).into_string();
        let mut b=vec![0_u8;165];b[..32].copy_from_slice(&[4;32]);b[32..64].copy_from_slice(&[5;32]);b[64..72].copy_from_slice(&123_u64.to_le_bytes());b[108]=1;
        let a=serde_json::json!({"owner":SPL,"data":[STANDARD.encode(&b),"base64"]});
        assert_eq!(vault_amount(&a,&mint,&pool),Some(123));assert!(vault_amount(&a,&pool,&mint).is_none());
    }
    #[test]fn metadata_restricts_urls(){
        let cid="Q".repeat(46);assert_eq!(metadata_urls(&format!("ipfs://{cid}")).len(),5);
        for url in ["http://127.0.0.1/a","https://169.254.169.254/a","https://evil.com/ipfs/abc","https://ipfs.io/ipfs/abc","https://ipfs.io@evil.com/a"]{assert!(metadata_urls(url).is_empty());}
        assert!(metadata_urls(&format!("ipfs://{cid}/../secret")).is_empty());
    }
}
