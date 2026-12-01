//! Historical reported-rate AMM arithmetic; no current fee schedule or executable quote.
use serde_json::Value;
const ZERO:&str="11111111111111111111111111111111";
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Reserves{pub x:u64,pub y:u64,pub rb:u64,pub rq:u64}
#[derive(Debug,PartialEq,Eq)]
pub struct ResultRow{pub base:u64,pub gross:u64,pub fees:[u64;4],pub payment:u64}
fn raw(v:&Value,k:&str)->Option<u64>{v.get(k)?.as_str()?.parse().ok()}
pub fn reserves(f:&Value)->Option<Reserves>{
    let x=raw(f,"pool_base_token_reserves")?;
    let rq=raw(f,"pool_quote_token_reserves")?;
    let off=f.get("virtual_quote_reserves")?.as_str()?.parse::<i128>().ok()?;
    let y=u64::try_from(i128::from(rq).checked_add(off)?).ok()?;
    (x>0&&y>0).then_some(Reserves{x,y,rb:x,rq})
}
pub fn rates(f:&Value)->Option<[u64;4]>{
    let mut r=[raw(f,"lp_fee_basis_points")?,raw(f,"protocol_fee_basis_points")?,raw(f,"coin_creator_fee_basis_points")?,raw(f,"cashback_fee_basis_points")?];
    if r[..3].iter().try_fold(0u64,|s,v|s.checked_add(*v))?>10_000{return None;}
    let creator=f.get("coin_creator")?.as_str()?;
    if creator.is_empty(){return None;}
    if creator==ZERO{r[2]=0;}
    (r.iter().try_fold(0u64,|s,v|s.checked_add(*v))?<=10_000).then_some(r)
}
fn fee_parts(q:u64,r:[u64;4])->Option<[u64;4]>{
    let mut v=[0;4];
    for (i,rate) in r.iter().enumerate(){
        v[i]=u64::try_from((u128::from(q)*u128::from(*rate)).div_ceil(10_000)).ok()?;
    }
    Some(v)
}
fn sum(v:[u64;4])->Option<u64>{v.iter().try_fold(0u64,|s,x|s.checked_add(*x))}
pub fn calculate(st:Reserves,r:[u64;4],b:u64,q:u64,buy:bool,ix:&str)->Option<ResultRow>{
    if st.x==0||st.y==0||sum(r)?>10_000{return None;}
    if buy&&matches!(ix,"buy_exact_quote_in"|"buy_exact_quote_in_v2"|"multi_hop_swap"){
        if q==0{return None;}
        let initial=u64::try_from(u128::from(q)*10_000/(10_000+u128::from(sum(r)?))).ok()?;
        let fees=fee_parts(initial,r)?;let total=sum(fees)?;
        let cap=q.checked_sub(total)?;
        let net=if ix=="multi_hop_swap"{cap}else{initial.min(cap)};
        let n=net.checked_sub(1)?;
        if n==0{return None;}
        let denominator=st.y.checked_add(n)?;
        let out=u64::try_from(u128::from(st.x)*u128::from(n)/u128::from(denominator)).ok()?;
        if out==0||out>=st.x||out>st.rb{return None;}
        return Some(ResultRow{base:out,gross:net,fees,payment:net.checked_add(total)?});
    }
    if b==0{return None;}
    let numerator=u128::from(st.y)*u128::from(b);
    let gross=if buy{
        if b>=st.x||b>st.rb{return None;}
        let gross=u64::try_from(numerator.div_ceil(u128::from(st.x-b))).ok()?;
        st.y.checked_add(gross)?;st.rq.checked_add(gross)?;gross
    }else{
        st.rb.checked_add(b)?;
        let gross=u64::try_from(numerator/u128::from(st.x.checked_add(b)?)).ok()?;
        if gross==0||gross>st.rq{return None;}
        gross
    };
    let fees=fee_parts(gross,r)?;let total=sum(fees)?;
    let payment=if buy{gross.checked_add(total)?}else{gross.checked_sub(total)?};
    Some(ResultRow{base:b,gross,fees,payment})
}
#[cfg(test)]
mod tests{
    use super::*;
    use serde_json::json;
    #[test] fn exact_input(){
        let st=Reserves{x:904275069780158,y:19573108196,rb:904275069780158,rq:19573108196};
        let v=calculate(st,[2,93,0,30],0,580800000,true,"buy_exact_quote_in").unwrap();
        assert_eq!(v.base,25747045324118);assert_eq!(v.fees,[114726,5334756,0,1720889]);
    }
    #[test] fn cap_binding_multi(){
        let st=Reserves{x:548807133195290,y:36817449027,rb:548807133195290,rq:19239139013};
        let v=calculate(st,[0,93,0,0],0,27247845,true,"multi_hop_swap").unwrap();
        assert_eq!((v.base,v.gross,v.payment),(402123626027,26996775,27247845));
        assert_eq!(v.fees,[0,251070,0,0]);
        assert_ne!(calculate(st,[0,93,0,0],0,27247845,true,"buy_exact_quote_in").unwrap().base,v.base);
    }
    #[test] fn creator_exemption(){
        let mut f=json!({"lp_fee_basis_points":"20","protocol_fee_basis_points":"5","coin_creator_fee_basis_points":"95","cashback_fee_basis_points":"0","coin_creator":ZERO});
        assert_eq!(rates(&f),Some([20,5,0,0]));
        f["cashback_fee_basis_points"]=Value::Null;assert_eq!(rates(&f),None);
    }
    #[test] fn standard_sell(){
        let st=Reserves{x:900,y:1000,rb:900,rq:1000};
        assert_eq!(calculate(st,[0,100,0,100],100,100,false,"sell").unwrap(),ResultRow{base:100,gross:100,fees:[0,1,0,1],payment:98});
    }
    #[test] fn bounds(){
        let st=Reserves{x:900,y:1000,rb:900,rq:1000};
        assert!(calculate(st,[0,0,0,0],900,0,true,"buy").is_none());
        assert!(calculate(st,[0,0,0,0],0,1,true,"buy_exact_quote_in").is_none());
        assert!(calculate(st,[0,0,0,0],u64::MAX,0,false,"sell").is_none());
        assert!(calculate(st,[0,10_001,0,0],1,0,true,"buy").is_none());
    }
}
