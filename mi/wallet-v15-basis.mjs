// Merge only the same V15 strict sale membership after an independent
// wider target-account replay. Conflicts block the entire target.
import assert from 'node:assert/strict';
const FULL='FULL_KNOWN_ACCOUNT_FIFO';
const id=(w,o)=>JSON.stringify([w,o.signature,o.slot,o.transactionIndex,o.account,o.mint,o.quantityRaw,o.proceedsLamports]);
const targetId=(w,o)=>JSON.stringify([w,o.account,o.mint]);
const source=o=>JSON.stringify(o.sourceLots??[]);
const raw=x=>typeof x==='string'&&/^\d+$/.test(x);
const valid=o=>o.classification===FULL&&[o.quantityRaw,o.knownBasisQuantityRaw,o.unknownBasisQuantityRaw,o.knownConsumedCostLamports,o.proceedsLamports].every(raw)&&o.quantityRaw===o.knownBasisQuantityRaw&&o.unknownBasisQuantityRaw==='0'&&typeof o.conditionalPnlLamports==='string'&&/^-?\d+$/.test(o.conditionalPnlLamports)&&BigInt(o.proceedsLamports)-BigInt(o.knownConsumedCostLamports)===BigInt(o.conditionalPnlLamports)&&Array.isArray(o.sourceLots)&&o.sourceLots.length>0&&o.sourceLots.every(l=>raw(l.quantityRaw)&&raw(l.costLamports))&&o.sourceLots.reduce((n,l)=>n+BigInt(l.quantityRaw),0n)===BigInt(o.quantityRaw)&&o.sourceLots.reduce((n,l)=>n+BigInt(l.costLamports),0n)===BigInt(o.knownConsumedCostLamports);
export function mergeV15Basis(base,targets){
 const rows=[],seen=new Set();
 for(const w of base.wallets)for(const o of w.inventoryReplay?.outcomes??[]){const k=id(w.wallet,o);assert(!seen.has(k),'duplicate V15 sale');seen.add(k);if(o.classification===FULL)assert(valid(o),'invalid V15 matched lot');rows.push({wallet:w.wallet,original:o,strict:o,source:'V15'})}
 const targetReports=[],targetKeys=new Set();
 for(const t of targets){
  const k=targetId(t.wallet,t),original=rows.filter(r=>targetId(r.wallet,r.original)===k),candidates=new Map(),blockers=[];
  assert(!targetKeys.has(k),'duplicate target');targetKeys.add(k);
  if(!t.usable)blockers.push('TARGET_REPLAY_UNQUALIFIED');
  for(const o of t.outcomes??[]){const k=id(t.wallet,o);if(candidates.has(k))blockers.push('DUPLICATE_TARGET_SALE');candidates.set(k,o)}
  for(const r of original){const o=candidates.get(id(t.wallet,r.original));if(!o){blockers.push('V15_SALE_NOT_REPRODUCED');continue}
   if(o.classification===FULL&&!valid(o))blockers.push('INVALID_REPLAY_LOTS');
   if(r.original.classification===FULL&&(!valid(o)||r.original.conditionalPnlLamports!==o.conditionalPnlLamports||source(r.original)!==source(o)))blockers.push('V15_MATCHED_LOT_CHANGED');
  }
  const recovery=blockers.length?[]:original.filter(r=>r.original.classification!==FULL&&valid(candidates.get(id(t.wallet,r.original))));
  for(const r of recovery){r.strict=candidates.get(id(t.wallet,r.original));r.source='V15_WIDER_ACCOUNT_REPLAY'}
  targetReports.push({wallet:t.wallet,account:t.account,mint:t.mint,usable:!blockers.length,blockers:[...new Set(blockers)],originalSales:original.length,recovered:recovery.length,additionalWindowSalesNotAdmitted:[...candidates.keys()].filter(k=>!seen.has(k)).length,proof:t.proof});
 }
 const matched=rows.filter(r=>r.strict.classification===FULL),recovered=matched.filter(r=>r.source!=='V15'),total=rs=>rs.reduce((n,r)=>n+BigInt(r.strict.conditionalPnlLamports),0n).toString();
 return {version:'CATEGORY5-V15-BASIS-INTEGRATION-1',scope:'ORIGINAL_V15_STRICT_SALE_MEMBERSHIP_ONLY',originalSales:rows.length,originalMatched:rows.filter(r=>r.original.classification===FULL).length,matched:matched.length,recovered:recovered.length,unmatched:rows.length-matched.length,conditionalMatchedPnlLamports:matched.length?total(matched):null,recoveredConditionalPnlLamports:total(recovered),targetReports,rows,externalPaymentScenarioChanged:false,netProfitVerified:false,inventoryVerified:false,category5Green:false,auditRpcRequests:0};
}
