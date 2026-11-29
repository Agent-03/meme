# R.10A — Execution Evidence Repair

**Status:** research-only. **No real orders, executable quote verification, or verified live fills.**

## Root cause

The November 29 audit found two conflicting meanings for the same provider field:

- Journal receive path previously wrote top-level `quoteContextResolved: e.quoteContextResolved !== false`, which mislabeled an **absent** provider value as `true`.
- The execution model required `raw.quoteContextResolved === true`. An absent value therefore blocked 63 recorded DIP modeling attempts as `QUOTE_CONTEXT_UNRESOLVED`.

In archived November 29 records, the *nested* `marketContext.quoteContextResolved` is correctly `null`, while the older top-level field is misleading. Never overwrite old raw journal files or retroactively claim those blocked attempts were executable.

Provider field reference: [PumpDev WebSocket API](https://pumpdev.io/data-api). The documentation says native SOL quote fields are normalized; `quoteContextResolved: false` identifies unresolved quote contexts, often involving non-SOL pairs. Its absence is **not** the same as an explicit `true` acknowledgement.

## Repaired classification (one shared source of truth)

`quote-context.mjs` is imported by both `journal.mjs` and `execution.mjs`:

| Provider observations | Stored `quoteContextResolved` | Evidence label | Model eligibility |
| --- | --- | --- | --- |
| Explicit `true`, no contradictions | `true` | `EXPLICIT_PROVIDER_TRUE` | May be MODEL_ONLY after all other gates |
| Explicit `false` | `false` | `EXPLICIT_PROVIDER_FALSE` | **Blocked**, always |
| Missing flag + consistent native-SOL PumpSwap fields | `null` | `CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS` | **MODEL_ONLY reserve scenario**, never actual quote |
| Missing or malformed flag + incomplete/mismatched evidence | `null` | `UNATTESTED_PROVIDER_FIELDS` | Blocked |

The corroboration path is limited to a *single causally received trade* with: `source=pumpswap`, `quoteMint` exactly native SOL, exact `quoteTokenDecimals=9`, no disabled quote lookup, `isCanonicalPool=true`, observed `pool===canonicalPool`, `baseMint===mint`, positive *same-receipt* normalized base/quote reserves, and consistent observed quote amount and SOL market cap. Explicit false cannot pass this fallback.

Bonding-curve virtual SOL/token balances are **not** substituted for verified canonical PumpSwap pool reserves; missing decimal normalization, non-SOL pair, mismatched pool identity, and unavailable USD conversion continue to block models.

PumpSwap may price against **effective quote reserves** (quote vault plus virtual quote reserves), rather than the raw quote vault. R.10A now records `virtualQuoteReserves` and `poolEffectiveQuoteReservesUi` in new journal receipts. If virtual reserves are nonzero but normalized effective quote reserves are missing, the model is blocked with `EFFECTIVE_POOL_RESERVES_MISSING_WITH_VIRTUAL`; otherwise it uses the *reported effective reserve amount* for MODEL_ONLY impact calculations. Still no independently verified real swap price.

## Better diagnostics without promoted trades

`reserveAssessment()` now emits `checks`, **all** `failedChecks`, `contextFailureDetail`, `contextProvenance`, `corroborationFailures` and caveats, in addition to the legacy primary `reason` code.

A source-supported reserve scenario is still explicitly `MODEL_ONLY` and `realOrder:false`, `executableQuoteVerified:false`. This is not an executable buy/sell quote. Its fees, true effective virtual reserves, route, spread, latency, pool state and sellability remain unverified.

Each new received trade journals exact provider declaration (`true`/`false`/`null`), provenance status, whether a model reserve scenario was supported, detailed failed requirements, and the absence of an executable quote. Prior journals retain their historical raw values unchanged.

### Read-only API and dashboard

`GET /api/execution-evidence` and `GET /api/focus.executionEvidence` report **since-process-start** counts of received trades, explicit provider true, corroborated SOL native context, unsupported context, reserve scenarios eligible for modeling, and top failure reasons. The dashboard's **Execution Evidence** strip shows these numbers with `MODEL ≠ FILL`. The one-ZIP audit exporter collects the new report alongside raw journals.

Counters are run-scoped; for historical day-level analysis use the event journals and do not treat prior misleading top-level `true` fields as provider attestations.

## Test and smoke-test

```powershell
cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
git switch feature/r10a-execution-evidence-repair
npm.cmd test
node --test test/quote-context-repair.test.mjs test/execution-evidence.integration.test.mjs
$env:PORT="8788"
npm.cmd start
```

Open `http://127.0.0.1:8788/`, then:

```powershell
$r = Invoke-RestMethod http://127.0.0.1:8788/api/execution-evidence
$r.counters
$r.byFailure
$r.recent | Select-Object -First 10
npm.cmd run audit:export
```

The success condition is **honest classification plus additional MODEL_ONLY reserve scenarios**, not that all blocked trades suddenly become profitable. If provider data remains incomplete, retain `UNVERIFIED` and repair upstream data before any further promotion. There is no enable-live-trading setting in this update.

**Release gate:** Keep PR in draft until the complete Windows test suite, journal and API integration test, and a genuine read-only provider feed smoke test are green. Never backfill the historical paper account with fictitious fills.
