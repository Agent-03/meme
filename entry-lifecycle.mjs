// Entry cards are only retired when a paper attempt has actually reached a
// terminal state in every recorded strategy ledger. In particular, an OPEN,
// PENDING_ENTRY or UNRESOLVED paper position must never be hidden as finished.
const FINISHED=new Set(['CLOSED','CANCELLED']);

export function canAutoRemoveEntry(positions=[]){
 const recorded=positions.filter(Boolean);
 return recorded.length>0&&recorded.every(p=>FINISHED.has(p.status));
}
