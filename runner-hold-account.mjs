// Independently funded Runner Hold paper account.
//
// Older Runner Hold trades were hypothetical copies of First Alert, and did
// not actually reserve a Runner Hold balance. Exclude those historical trades
// from the new $1,000 account rather than retroactively spend its cash.
// Cash and inventory are reconstructed from the durable Runner Hold ledger.
import {v21PaperAccount} from './selective-v21-account.mjs';

export const RUNNER_HOLD_ACCOUNT_MODE='RUNNER_HOLD_FUNDED_V1';
export const DEFAULT_RUNNER_HOLD_ACCOUNT_RULES=Object.freeze({
 startingCashUsd:1000,stakeUsd:50
});
export function runnerHoldPaperAccount(positions=new Map(),rules=DEFAULT_RUNNER_HOLD_ACCOUNT_RULES){
 const all=positions instanceof Map?[...positions.values()]:Array.isArray(positions)?positions:[];
 const funded=all.filter(p=>p?.fundingMode===RUNNER_HOLD_ACCOUNT_MODE);
 const legacy=all.length-funded.length;
 const account=v21PaperAccount(funded,rules);
 return {
  ...account,
  strategy:'RUNNER_HOLD',fundingMode:RUNNER_HOLD_ACCOUNT_MODE,
  fundedPositions:funded.length,legacyUnfundedPositions:legacy,
  note:'Separate $1,000 Runner Hold virtual account with $50 per future observed First Alert entry. Cash is allocated at OPEN and returned only after a later distinct observed trade exit. Interrupted or unresolved positions remain reserved. Historical pre-account Runner Hold positions are preserved as unfinanced comparisons, excluded from this account. Indicative FDV P&L is not an executable return.'
 };
}
