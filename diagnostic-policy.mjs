// Only material changes should produce a per-token paper diagnostic journal row.
// Unchanged evaluations remain in the live snapshot and are summarized once per
// configured period by the server. A new process may record a first transition.
export function coalescePaperDiagnostic(token,signature,now){
 if(typeof signature!=='string'||!Number.isFinite(now))
  throw Error('Diagnostic signature and observation timestamp required');
 if(token.paperDiagnosticLogKey===signature)return false;
 token.paperDiagnosticLogKey=signature;
 token.paperDiagnosticLoggedAt=now;
 return true;
}
