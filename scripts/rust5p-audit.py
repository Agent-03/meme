#!/usr/bin/env python3
"""RUST.5P real live operational and Linux host audit. Read-only; no secrets."""
import argparse
import json
import os
from pathlib import Path
import shutil
import statistics
import time
import urllib.request

BASE = "http://127.0.0.1:8788/api/mi/"
def read(route):
    with urllib.request.urlopen(BASE + route, timeout=10) as response:
        return json.load(response)

def proc_text(path):
    try:
        return Path(path).read_text()
    except (OSError, ValueError):
        return ""

def find_pid():
    candidates = []
    for p in Path("/proc").iterdir():
        if p.name.isdecimal() and proc_text(p / "comm").strip() == "meme-engine":
            candidates.append(int(p.name))
    return candidates[0] if len(candidates) == 1 else None

def host_sample(pid, directory):
    host = {}
    cpu = proc_text("/proc/stat").splitlines()
    if cpu:
        parts = cpu[0].split()
        if parts[0] == "cpu" and len(parts) >= 9:
            vals = [int(x) for x in parts[1:9]]
            host["cpuTicks"] = {"total": sum(vals), "idle": vals[3], "iowait": vals[4]}
    if pid:
        text = proc_text(f"/proc/{pid}/stat")
        if ")" in text:
            v = text.rsplit(")", 1)[1].split()
            if len(v) >= 22:
                host["process"] = {"pid": pid, "cpuTicks": int(v[11]) + int(v[12]),
                                   "startTicks": int(v[19]), "threads": int(v[17]),
                                   "rssBytes": int(v[21]) * os.sysconf("SC_PAGE_SIZE")}
        io = {}
        for line in proc_text(f"/proc/{pid}/io").splitlines():
            if ":" in line:
                key, value = line.split(":", 1)
                if key in {"read_bytes", "write_bytes", "rchar", "wchar", "syscr", "syscw"}:
                    io[key] = int(value.strip())
        if io:
            host["processIo"] = io
    try:
        stat = directory.stat()
        major, minor = os.major(stat.st_dev), os.minor(stat.st_dev)
        for line in proc_text("/proc/diskstats").splitlines():
            fields = line.split()
            if len(fields) >= 14 and (int(fields[0]), int(fields[1])) == (major, minor):
                host["disk"] = {"device": fields[2], "reads": int(fields[3]), "readSectors": int(fields[5]),
                                "readMs": int(fields[6]), "writes": int(fields[7]), "writeSectors": int(fields[9]),
                                "writeMs": int(fields[10]), "inFlight": int(fields[11]),
                                "ioMs": int(fields[12]), "weightedIoMs": int(fields[13])}
                break
        host["freeBytes"] = shutil.disk_usage(directory).free
        for name in ("meme-rust-v1.sqlite-wal", "meme-token-v1.sqlite-wal"):
            path = directory / name
            host[name] = path.stat().st_size if path.exists() else 0
    except OSError:
        host["diskUnavailable"] = True
    host["pressure"] = {}
    for name in ("cpu", "io", "memory"):
        text = proc_text("/proc/pressure/" + name)
        if text:
            host["pressure"][name] = text.strip()
    return host

def percentile(values, fraction):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int((len(ordered) - 1) * fraction + .999999))]

def diff(first, last, key):
    return last[key] - first[key]

def summarize(samples, seconds):
    valid = [s for s in samples if "error" not in s]
    checks = {"allSamplesAvailable": len(valid) == len(samples), "enoughSamples": len(valid) >= 3}
    metrics, review = {}, []
    if len(valid) < 3:
        return checks, metrics, review
    first, last = valid[0], valid[-1]
    span = max(.001, last["elapsedSeconds"] - first["elapsedSeconds"])
    a, b = first["ingestion"], last["ingestion"]
    u, v = first["storage"], last["storage"]
    x, y = first["index"], last["index"]
    lags = [s["index"]["lagReceipts"] for s in valid]
    full = sum(s["ingestion"]["inputQueueDepth"] >= s["ingestion"]["inputQueueCapacity"] for s in valid) / len(valid)
    prepared_full = sum(s["ingestion"]["preparedQueueDepth"] >= s["ingestion"]["preparedQueueCapacity"] for s in valid) / len(valid)
    waits = diff(a,b,"inputQueueWaitMs")
    batches = diff(u,v,"batchesCommitted")
    decode_batches = diff(a,b,"decodeBatches")
    gap_delta = diff(a,b,"coverageGaps")
    reconnect_delta = diff(a,b,"reconnects")
    checks.update({
        "durationCovered": span >= seconds * .95,
        "activeSubscriptions": all(s["ingestion"]["connected"] and s["ingestion"]["acknowledgedSubscriptions"] == s["ingestion"]["expectedSubscriptions"] for s in valid),
        "noNewCoverageGaps": gap_delta == 0 and reconnect_delta == 0,
        "healthyStorageAndIndex": all(s["storage"]["healthy"] and s["index"]["healthy"] and not s["ingestion"]["pipelineFailed"] for s in valid),
        "noBatchFailures": all(s["storage"]["batchesFailed"] == 0 for s in valid),
        "receiptsIncreasing": diff(u,v,"committedReceipts") > 0,
        "tradesIncreasing": diff(x,y,"indexedTrades") > 0,
        "noCounterReset": all(s["status"]["uptimeSeconds"] >= first["status"]["uptimeSeconds"] for s in valid)
            and diff(a,b,"receivedMessages") >= 0 and diff(x,y,"cursor") >= 0 and batches >= 0 and waits >= 0
            and all(q["status"]["uptimeSeconds"] >= p["status"]["uptimeSeconds"] for p,q in zip(valid,valid[1:])),
        "queueSaturationBelow5Percent": full < .05,
        "queueWaitControlled": 0 <= waits < span * 1000 * .05,
        "indexLagControlled": lags[-1] <= max(5000,lags[0]) and statistics.median(lags[-max(2,len(lags)//3):]) <= 5000,
        "durabilityPreserved": all(s["storage"]["synchronous"] == "FULL" and s["storage"]["journalMode"] == "WAL" for s in valid),
        "coverageNeverClaimedComplete": all(not s["index"]["coverageComplete"] and not s["ingestion"]["coverageComplete"] for s in valid),
        "checkpointHealthy": diff(u,v,"checkpointErrors") == 0,
    })
    # Lifetime maxima are not interval maxima; sampled lastCommitMs is not a
    # per-commit histogram. Explicitly keep these distinct.
    commit_samples = [s["storage"]["lastCommitMs"] for s in valid]
    metrics.update({
        "sampleSpanSeconds": span, "receiptsPerSecond": diff(u,v,"committedReceipts")/span,
        "liveReceiptsPerSecond": diff(u,v,"liveReceipts")/span,
        "enrichmentReceiptsPerSecond": diff(u,v,"enrichmentReceipts")/span,
        "indexedTradesDelta": diff(x,y,"indexedTrades"), "indexedTokensDelta": diff(x,y,"indexedTokens"),
        "meanRecordsPerCommit": diff(u,v,"committedReceipts")/batches if batches>0 else None,
        "meanSqlWriteMs": diff(u,v,"totalSqlWriteMs")/batches if batches>0 else None,
        "meanSyncCommitMs": diff(u,v,"totalSyncCommitMs")/batches if batches>0 else None,
        "meanDecodeBatchMs": diff(a,b,"totalDecodeMs")/decode_batches if decode_batches>0 else None,
        "sampledLastCommitP95Ms": percentile(commit_samples,.95),
        "lifetimeMaxCommitMs": v["maxCommitMs"],
        "lifetimeMaxSyncCommitMs": v["maxSyncCommitMs"],
        "lifetimeMaxQueueWaitMs": v["maxQueueWaitMs"],
        "lifetimeMaxDecodeMs": b["maxDecodeMs"],
        "lifetimeMaxInputQueueWaitMs": b["maxInputQueueWaitMs"],
        "fullQueueSampleFraction": full,"preparedQueueFullSampleFraction":prepared_full,
        "fullQueueWaitMsDelta":waits,"medianLagReceipts":statistics.median(lags),
        "maxLagReceipts":max(lags),"finalLagReceipts":lags[-1],
        "checkpointRunsDelta":diff(u,v,"checkpointRuns"),"checkpointErrorsDelta":diff(u,v,"checkpointErrors"),
        "walBytes":v["walBytes"],"walFrames":v["walFrames"],"checkpointedFrames":v["checkpointedFrames"],
        "coverageGapsDelta":gap_delta,"reconnectsDelta":reconnect_delta,
        "gapReasonDeltas":{k:n-a.get("gapReasons",{}).get(k,0) for k,n in b.get("gapReasons",{}).items()},
        "lastGapReason":b.get("lastGapReason"),"pendingEventsStart":x["pendingEvents"],"pendingEventsEnd":y["pendingEvents"],
        "qualifiedTokens":y["qualifiedTokens"],"recoveryByKind":y["recoveryByKind"],
        "dueRecoveryJobs":y.get("dueRecoveryJobs"),"recoveryRetryReasons":y.get("recoveryRetryReasons"),
        "rejectionCounts":y["rejectionCounts"],"counters":y["counters"],
    })
    if metrics["lifetimeMaxCommitMs"]>=100:
        review.append("Lifetime commit maximum exceeds 100 ms target; inspect SQL/sync timings and host I/O.")
    if not y["qualifiedTokens"]:
        review.append("No qualified tokens at end; inspect rejection reasons and evidence coverage.")
    if y["pendingEvents"]>x["pendingEvents"]:
        review.append("Pending events increased; recovery throughput and unresolved identity coverage need review.")
    if not b["solFresh"] or not b["usdcFresh"]:
        review.append("Quote oracle freshness failed at final sample.")
    h0,h1=first.get("host",{}),last.get("host",{})
    if "cpuTicks" in h0 and "cpuTicks" in h1:
        t=diff(h0["cpuTicks"],h1["cpuTicks"],"total")
        if t>0:
            metrics["hostCpuBusyPercent"]=100*(t-diff(h0["cpuTicks"],h1["cpuTicks"],"idle")-diff(h0["cpuTicks"],h1["cpuTicks"],"iowait"))/t
            metrics["hostCpuIoWaitPercent"]=100*diff(h0["cpuTicks"],h1["cpuTicks"],"iowait")/t
    if "process" in h0 and "process" in h1 and h0["process"]["startTicks"]==h1["process"]["startTicks"]:
        metrics["processCpuCoreEquivalent"]=diff(h0["process"],h1["process"],"cpuTicks")/os.sysconf("SC_CLK_TCK")/span
        metrics["processRssBytes"]=h1["process"]["rssBytes"]
        if "processIo" in h0 and "processIo" in h1:
            metrics["processWriteBytesPerSecond"]=diff(h0["processIo"],h1["processIo"],"write_bytes")/span
            metrics["processReadBytesPerSecond"]=diff(h0["processIo"],h1["processIo"],"read_bytes")/span
    else:
        review.append("Process profiling unavailable or PID changed; run as engine owner with --pid.")
    if "disk" in h0 and "disk" in h1 and h0["disk"]["device"]==h1["disk"]["device"]:
        d,e=h0["disk"],h1["disk"]
        writes=diff(d,e,"writes")
        metrics.update(diskDevice=e["device"],diskWritesPerSecond=writes/span,
                       diskWriteBytesPerSecond=diff(d,e,"writeSectors")*512/span,
                       diskMeanWriteMs=diff(d,e,"writeMs")/writes if writes>0 else None,
                       diskBusyPercent=100*diff(d,e,"ioMs")/(span*1000),
                       diskAverageQueueDepth=diff(d,e,"weightedIoMs")/(span*1000))
    else:
        review.append("Mounted volume device counters unavailable; inspect EBS/OS telemetry separately.")
    return checks,metrics,review

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--seconds",type=int,default=300)
    parser.add_argument("--interval",type=int,default=5)
    parser.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    parser.add_argument("--pid",type=int)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    if args.seconds<15 or args.interval<1 or args.interval>=args.seconds:
        parser.error("require seconds >= 15 and 1 <= interval < seconds")
    pid=args.pid or find_pid()
    start=time.monotonic()
    samples=[]
    while True:
        sample={"elapsedSeconds":round(time.monotonic()-start,3)}
        try:
            sample.update(status=read("status"),ingestion=read("ingestion"),storage=read("storage"),index=read("token-intelligence"))
            if sample["status"]["phase"]!="RUST.5P":
                raise ValueError("wrong runtime phase")
            sample["host"]=host_sample(pid,args.directory)
        except Exception as exc:
            sample["error"]=type(exc).__name__
        samples.append(sample)
        if time.monotonic()-start>=args.seconds:
            break
        time.sleep(min(args.interval,max(0,args.seconds-(time.monotonic()-start))))
    checks,metrics,review=summarize(samples,args.seconds)
    report={"scope":"RUST.5P_REAL_LIVE_PROFILE","checks":checks,"metrics":metrics,"reviewFlags":review,
            "operationalPassed":bool(checks) and all(checks.values()),"fullAcceptanceRequiresManualEvidenceReview":True,"samples":samples}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:
        json.dump(report,out,indent=2)
    print(json.dumps({k:v for k,v in report.items() if k!="samples"},indent=2))
    return 0 if report["operationalPassed"] else 1

if __name__=="__main__":
    raise SystemExit(main())
