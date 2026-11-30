//! Offline NDJSON decoder; reads stdin, writes JSON lines. No network or DB writes.
use meme_decoder::decode_receipt;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn main() -> io::Result<()> {
    let input = io::stdin();
    let mut reader = input.lock();
    let output = io::stdout();
    let mut out = io::BufWriter::new(output.lock());
    let mut line = String::new();
    let (mut seen, mut decoded, mut skipped, mut malformed, mut events, mut rejected) = (0_u64,0_u64,0_u64,0_u64,0_u64,0_u64);
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 { break; }
        seen += 1;
        if line.len() > 8 * 1024 * 1024 { malformed += 1; continue; }
        let Ok(record) = serde_json::from_str::<Value>(&line) else { malformed += 1; continue; };
        let Some(report) = decode_receipt(&record) else { skipped += 1; continue; };
        decoded += 1;
        events += report.events.len() as u64;
        rejected += report.rejected as u64;
        writeln!(out, "{}", json!({"line":seen,"report":report}))?;
    }
    out.flush()?;
    eprintln!("{}", json!({"records":seen,"decodedReceipts":decoded,"skipped":skipped,"malformed":malformed,"events":events,"rejected":rejected,"scope":"OFFLINE_RECEIPT_DECODING_ONLY"}));
    Ok(())
}
