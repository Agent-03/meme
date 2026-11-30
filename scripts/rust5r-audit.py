#!/usr/bin/env python3
"""Read-only sustained RUST.5R evidence audit; no provider calls or DB writes."""
import argparse
import json
import statistics
import time
import urllib.request
from pathlib import Path

def read(path):
    with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/" + path, timeout=10) as response:
        return json.load(response)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=300)
    parser.add_argument("--interval", type=int, default=5)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.seconds < 15 or args.interval < 1 or args.interval >= args.seconds:
        parser.error("use seconds >= 15 and 1 <= interval < seconds")
    start = time.monotonic()
    samples = []
    while True:
        sample = {"elapsedSeconds": round(time.monotonic() - start, 3)}
        try:
            sample.update(ingestion=read("ingestion"), storage=read("storage"),
                          index=read("token-intelligence"))
        except Exception as exc:
            sample["error"] = type(exc).__name__
        samples.append(sample)
        if time.monotonic() - start >= args.seconds:
            break
        time.sleep(min(args.interval, max(0, args.seconds - (time.monotonic() - start))))
    valid = [s for s in samples if "error" not in s]
    checks, metrics, review = {}, {}, []
    if len(valid) >= 2:
        first, last = valid[0], valid[-1]
        span = max(0.001, last["elapsedSeconds"] - first["elapsedSeconds"])
        a, b = first["ingestion"], last["ingestion"]
        x, y = first["index"], last["index"]
        u, v = first["storage"], last["storage"]
        lags = [s["index"]["lagReceipts"] for s in valid]
        full = sum(s["ingestion"]["inputQueueDepth"] >= s["ingestion"]["inputQueueCapacity"] for s in valid)
        waits = b.get("inputQueueWaitMs", 0) - a.get("inputQueueWaitMs", 0)
        metrics = {
            "sampleSpanSeconds": span,
            "receiptsPerSecond": (v["committedReceipts"] - u["committedReceipts"]) / span,
            "indexedTradesDelta": y["indexedTrades"] - x["indexedTrades"],
            "indexedTokensDelta": y["indexedTokens"] - x["indexedTokens"],
            "pendingEventsStart": x["pendingEvents"], "pendingEventsEnd": y["pendingEvents"],
            "medianLagReceipts": statistics.median(lags), "maxLagReceipts": max(lags),
            "finalLagReceipts": lags[-1], "fullQueueSampleFraction": full / len(valid),
            "fullQueueWaitMsDelta": waits, "maxInputQueueWaitMs": b.get("maxInputQueueWaitMs"),
            "maxCommitMs": v["maxCommitMs"], "qualifiedTokens": y["qualifiedTokens"],
            "rejectionCounts": y.get("rejectionCounts", {}), "recoveryByKind": y.get("recoveryByKind", {}),
            "eventStates": y.get("eventStates", {}), "counters": y["counters"],
        }
        checks = {
            "allSamplesAvailable": len(valid) == len(samples),
            "activeSubscriptions": all(s["ingestion"]["connected"] and s["ingestion"]["acknowledgedSubscriptions"] == s["ingestion"]["expectedSubscriptions"] for s in valid),
            "storageAndIndexHealthy": all(s["storage"]["healthy"] and s["index"]["healthy"] for s in valid),
            "noPipelineFailure": all(not s["ingestion"]["pipelineFailed"] for s in valid),
            "noNewBatchFailures": v["batchesFailed"] == u["batchesFailed"] == 0,
            "receiptsIncreasing": v["committedReceipts"] > u["committedReceipts"],
            "tradesIncreasing": y["indexedTrades"] > x["indexedTrades"],
            "noCounterReset": b["receivedMessages"] >= a["receivedMessages"] and y["cursor"] >= x["cursor"],
            "noSustainedQueueSaturation": full / len(valid) < 0.25 and 0 <= waits < span * 1000 * 0.25,
            "indexLagControlled": lags[-1] <= max(5000, lags[0]) and statistics.median(lags[-max(2,len(lags)//3):]) <= 5000,
            "coverageNeverClaimedComplete": all(not s["index"]["coverageComplete"] and not s["ingestion"]["coverageComplete"] for s in valid),
        }
        if not y["qualifiedTokens"]:
            review.append("No qualified tokens at final sample; inspect rejectionCounts.")
        if not b.get("solFresh") or not b.get("usdcFresh"):
            review.append("One or both quote oracles are stale at final sample.")
        if b["coverageGaps"] != a["coverageGaps"]:
            review.append("Coverage gaps increased; no automatic history repair assumed.")
        if y["pendingEvents"] > x["pendingEvents"]:
            review.append("Unresolved evidence grew; inspect recovery counters and active backlog.")
    else:
        checks["enoughSamples"] = False
    report = {"scope":"REAL_LIVE_OPERATIONAL_AUDIT", "checks":checks, "metrics":metrics,
              "reviewFlags":review, "operationalPassed":bool(checks) and all(checks.values()),
              "fullAcceptanceRequiresManualEvidenceReview":True, "samples":samples}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x") as out:
        json.dump(report, out, indent=2)
    print(json.dumps({k:v for k,v in report.items() if k != "samples"},indent=2))
    return 0 if report["operationalPassed"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
