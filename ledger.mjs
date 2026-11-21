// Persistable, cumulative per-token trade observations.
// Rolling market windows are intentionally separate: those can decay, these never do.
const valid = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const bounded = (n, fallback = 0) => valid(n) ? n : fallback;
const MAX_WALLETS = 10000;
export function createLedger(saved = {}) {
 const wallets = Array.isArray(saved.buyerWallets)
  ? saved.buyerWallets.filter(x => typeof x === 'string' && x.length <= 60).slice(0, MAX_WALLETS) : [];
 return {
  buys: Math.floor(bounded(saved.buys)), sells: Math.floor(bounded(saved.sells)),
  buySol: bounded(saved.buySol), sellSol: bounded(saved.sellSol),
  knownVolumeEvents: Math.floor(bounded(saved.knownVolumeEvents)),
  missingVolumeEvents: Math.floor(bounded(saved.missingVolumeEvents)),
  firstObservedAt: bounded(saved.firstObservedAt, null),
  lastObservedAt: bounded(saved.lastObservedAt, null),
  buyers: new Set(wallets),
  buyersTruncated: !!saved.buyersTruncated
 };
}
export function recordLedger(ledger, trade) {
 if(!trade || !['buy','sell'].includes(trade.side)) return ledger;
 if (trade.side === 'buy') {
  ledger.buys++;
  if (typeof trade.wallet === 'string' && trade.wallet) {
   if (ledger.buyers.size < MAX_WALLETS) ledger.buyers.add(trade.wallet);
   else if (!ledger.buyers.has(trade.wallet)) ledger.buyersTruncated = true;
  }
  if (valid(trade.sol)) ledger.buySol += trade.sol;
 } else {
  ledger.sells++;
  if (valid(trade.sol)) ledger.sellSol += trade.sol;
 }
 if (valid(trade.sol)) ledger.knownVolumeEvents++;
 else ledger.missingVolumeEvents++;
 if(ledger.firstObservedAt === null || trade.at < ledger.firstObservedAt) ledger.firstObservedAt = trade.at;
 if(ledger.lastObservedAt === null || trade.at > ledger.lastObservedAt) ledger.lastObservedAt = trade.at;
 return ledger;
}
export function publicLedger(ledger) {
 return {
  buys: ledger.buys, sells: ledger.sells, count: ledger.buys + ledger.sells,
  buySol: ledger.knownVolumeEvents ? ledger.buySol : null,
  sellSol: ledger.knownVolumeEvents ? ledger.sellSol : null,
  totalSol: ledger.knownVolumeEvents ? ledger.buySol + ledger.sellSol : null,
  buyers: ledger.buyers.size,
  buyersTruncated: ledger.buyersTruncated,
  knownVolumeEvents: ledger.knownVolumeEvents,
  missingVolumeEvents: ledger.missingVolumeEvents,
  firstObservedAt: ledger.firstObservedAt,
  lastObservedAt: ledger.lastObservedAt,
  scope: 'Observed since first active subscription; does not include trades before subscription or during gaps'
 };
}
export function saveLedger(ledger) {
 return {...publicLedger(ledger), buyerWallets:[...ledger.buyers]};
}
