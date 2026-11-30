//! Explicit offline import/verify. No live collector or legacy database mutation.
use meme_storage::{Commit, Options, Prepared, Store, DB_NAME, MAX_BATCH_BYTES, MAX_BATCH_RECORDS, MAX_RECEIPT_BYTES};
use std::{error::Error, io::{self, BufRead, Read}, path::PathBuf, time::Instant};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() != 2 || (args[0] != "import" && args[0] != "verify") {
        return Err("usage: meme-store import|verify DIRECTORY (import reads NDJSON stdin)".into());
    }
    let directory = PathBuf::from(&args[1]);
    if args[0] == "verify" && !directory.join(DB_NAME).is_file() {
        return Err("verification requires an existing Rust database".into());
    }
    let store = Store::open(Options::new(directory))?;
    let handle = store.handle();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let result = rt.block_on(async {
        if args[0] == "verify" {
            let report = handle.verify().await?;
            println!("{}",serde_json::to_string_pretty(&report)?);
            if !report.passed { return Err("integrity verification failed".into()); }
            return Ok::<(),Box<dyn Error>>(());
        }
        let start = Instant::now();
        let input = io::stdin();
        let mut reader = input.lock();
        let mut batch = Vec::new();
        let mut bytes = 0_usize;
        let mut lines = 0_u64;
        let mut blank = 0_u64;
        let mut totals = Commit::default();
        loop {
            let mut raw = Vec::new();
            let n = Read::take(&mut reader,(MAX_RECEIPT_BYTES+2) as u64).read_until(b'\n',&mut raw)?;
            if n == 0 { break; }
            lines += 1;
            if raw.last() == Some(&b'\n') {
                raw.pop();
                if raw.last() == Some(&b'\r') { raw.pop(); }
            }
            if raw.is_empty() { blank += 1; continue; }
            if raw.len() > MAX_RECEIPT_BYTES {
                return Err(format!("record {lines} exceeds safety limit; import stopped, rerun is idempotent").into());
            }
            let p = Prepared::from_raw(raw)?;
            if batch.len() >= MAX_BATCH_RECORDS || bytes + p.weight() > MAX_BATCH_BYTES {
                totals.merge(handle.submit(std::mem::take(&mut batch)).await?);
                bytes = 0;
            }
            bytes += p.weight();
            batch.push(p);
        }
        if !batch.is_empty() { totals.merge(handle.submit(batch).await?); }
        let elapsed = start.elapsed().as_secs_f64();
        println!("{}",serde_json::to_string_pretty(&serde_json::json!({
            "recordsRead":lines,"blankLines":blank,"commit":totals,
            "elapsedSeconds":elapsed,"recordsPerSecond":lines as f64/elapsed.max(0.000001),
            "storage":handle.status(),"scope":"OFFLINE_IMPORT_RECEIPT_OCCURRENCES"
        }))?);
        Ok(())
    });
    drop(handle);
    let closed = store.close();
    result?;
    closed?;
    Ok(())
}
