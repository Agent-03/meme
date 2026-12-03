// Snapshot of public provider recipient documentation, not proof of route or service usage.
export const RECIPIENT_REGISTRY_VERSION='CATEGORY5-RECIPIENT-REGISTRY-1';
export const RECIPIENT_REGISTRY=[
  {
    "provider": "HELIUS_SENDER",
    "source": "https://www.helius.dev/blog/zero-slot",
    "addresses": [
      "4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE",
      "D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ",
      "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta",
      "5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn",
      "2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD",
      "2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ",
      "wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF",
      "3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT",
      "4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey",
      "4TQLFNWK8AovT1gFvda5jfw2oJeRMKEmw7aH6MGBJ3or"
    ]
  },
  {
    "provider": "ASTRALANE",
    "source": "https://astralane.gitbook.io/docs/low-latency/endpoints-and-configs",
    "addresses": [
      "astrazznxsGUhWShqgNtAdfrzP2G83DzcWVJDxwV9bF",
      "astra4uejePWneqNaJKuFFA8oonqCE1sqF6b45kDMZm",
      "astra9xWY93QyfG6yM8zwsKsRodscjQ2uU2HKNL5prk",
      "astraRVUuTHjpwEVvNBeQEgwYx9w9CFyfxjYoobCZhL",
      "astraEJ2fEj8Xmy6KLG7B3VfbKfsHXhHrNdCQx7iGJK",
      "astraubkDw81n4LuutzSQ8uzHCv4BhPVhfvTcYv8SKC",
      "astraZW5GLFefxNPAatceHhYjfA1ciq9gvfEg2S47xk",
      "astrawVNP4xDBKT7rAdxrLYiTSTdqtUr63fSMduivXK"
    ]
  }
];
const byAddress=new Map(RECIPIENT_REGISTRY.flatMap(g=>g.addresses.map(address=>[address,{provider:g.provider,source:g.source}])));
if(byAddress.size!==RECIPIENT_REGISTRY.reduce((n,g)=>n+g.addresses.length,0))throw Error('duplicate documented recipient');
export function documentedRecipient(address){
 const match=byAddress.get(address);
 return match?{recipientRole:'DOCUMENTED_TIP_RECIPIENT_ADDRESS',provider:match.provider,source:match.source,paymentPurposeVerified:false,submissionRouteVerified:false}:{recipientRole:'UNRESOLVED_RECIPIENT',provider:null,source:null,paymentPurposeVerified:false,submissionRouteVerified:false};
}
export function summarizeRecipients(recipients){
 const groups=new Map(),seen=new Set();
 for(const r of recipients){
  if(seen.has(r.destination)||!Number.isSafeInteger(r.transfers)||r.transfers<1||typeof r.lamports!=='string'||!/^\d+$/.test(r.lamports))throw Error('invalid recipient aggregate');
  seen.add(r.destination);
  const label=documentedRecipient(r.destination),k=label.provider??'UNRESOLVED';
  const g=groups.get(k)??{provider:k,recipientCount:0,transferObservations:0,lamports:0n};
  g.recipientCount++;g.transferObservations+=r.transfers;g.lamports+=BigInt(r.lamports);groups.set(k,g);
 }
 return [...groups.values()].map(g=>({...g,lamports:g.lamports.toString()}));
}
