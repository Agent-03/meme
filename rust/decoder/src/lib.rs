//! Native Anchor event decoder; pinned schema projections from the Node reference.
//! Does not infer price, token ownership, canonical mixed-path order or profit.
pub mod fee_research;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::HashMap, sync::OnceLock};

pub const PUMPFUN: &str = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
pub const PUMPSWAP: &str = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const CPI: [u8; 8] = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d];
const MAX_EVENT: usize = 16_384;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Program { Pumpfun, Pumpswap }
impl Program {
    fn key(self) -> &'static str {
        match self { Self::Pumpfun => "pumpfun", Self::Pumpswap => "pumpswap" }
    }
    fn from_id(id: &str) -> Option<Self> {
        match id { PUMPFUN => Some(Self::Pumpfun), PUMPSWAP => Some(Self::Pumpswap), _ => None }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FieldType {
    Primitive(String),
    Vector { vec: Box<FieldType> },
    Array { array: (Box<FieldType>, usize) },
    Defined { defined: DefinedName },
}
#[derive(Deserialize)]
struct DefinedName { name: String }
#[derive(Deserialize)]
struct Schema { discriminator: Option<[u8; 8]>, fields: Vec<(String, FieldType)> }
type Schemas = HashMap<String, Schema>;
#[derive(Deserialize)]
struct Variant { blob: String, schemas: Schemas }
#[derive(Deserialize)]
struct Registry {
    blobs: HashMap<String, String>,
    schemas: HashMap<String, Schemas>,
    variants: HashMap<String, Vec<Variant>>,
    known: HashMap<String, HashMap<String, String>>,
}
fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(|| serde_json::from_str(include_str!("../schema.json")).expect("checked-in decoder schema"))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeEvent {
    pub program: Program,
    pub name: String,
    pub fields: Map<String, Value>,
    pub schema_blob: String,
    pub payload: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opaque_tail_hex: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Unknown {
    pub program: Program,
    pub payload: String,
    pub reason: &'static str,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodeReport {
    pub events: Vec<NativeEvent>,
    pub rejected: usize,
    pub ignored: usize,
    pub unknown: Vec<Unknown>,
    pub failed_invocation: bool,
    pub truncated: bool,
    // True only when both sources contribute unmatched events.
    pub mixed_order_unverified: bool,
}
#[derive(Debug, PartialEq, Eq)]
pub enum DecodeError {
    Size, Discriminator, Truncated, Bool, StringLimit, Utf8, VectorLimit, Type, Trailing,
}
impl DecodeError {
    fn label(&self) -> &'static str {
        match self {
            Self::Size => "EVENT_SIZE", Self::Discriminator => "UNKNOWN_DISCRIMINATOR",
            Self::Truncated => "TRUNCATED_EVENT", Self::Bool => "INVALID_BOOL",
            Self::StringLimit => "STRING_LIMIT", Self::Utf8 => "INVALID_UTF8",
            Self::VectorLimit => "VECTOR_LIMIT", Self::Type => "UNSUPPORTED_TYPE",
            Self::Trailing => "TRAILING_BYTES",
        }
    }
}
struct Reader<'a> { bytes: &'a [u8], pos: usize }
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        let end = self.pos.checked_add(n).ok_or(DecodeError::Truncated)?;
        let b = self.bytes.get(self.pos..end).ok_or(DecodeError::Truncated)?;
        self.pos = end;
        Ok(b)
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N], DecodeError> {
        self.take(N)?.try_into().map_err(|_| DecodeError::Truncated)
    }
    fn fields(&mut self, fields: &[(String, FieldType)], defs: &Schemas, depth: usize) -> Result<Map<String, Value>, DecodeError> {
        if depth > 8 { return Err(DecodeError::Type); }
        fields.iter().map(|(name, ty)| Ok((name.clone(), self.field(ty, defs, depth + 1)?))).collect()
    }
    fn field(&mut self, ty: &FieldType, defs: &Schemas, depth: usize) -> Result<Value, DecodeError> {
        if depth > 8 { return Err(DecodeError::Type); }
        Ok(match ty {
            FieldType::Primitive(t) => match t.as_str() {
                "pubkey" => Value::String(bs58::encode(self.take(32)?).into_string()),
                "bool" => match self.take(1)?[0] {
                    0 => Value::Bool(false), 1 => Value::Bool(true), _ => return Err(DecodeError::Bool),
                },
                "u8" => Value::from(self.take(1)?[0]),
                "u16" => Value::from(u16::from_le_bytes(self.array()?)),
                "u64" => Value::String(u64::from_le_bytes(self.array()?).to_string()),
                "i64" => Value::String(i64::from_le_bytes(self.array()?).to_string()),
                "i128" => Value::String(i128::from_le_bytes(self.array()?).to_string()),
                "string" => {
                    let len = u32::from_le_bytes(self.array()?) as usize;
                    if len > 1024 { return Err(DecodeError::StringLimit); }
                    Value::String(std::str::from_utf8(self.take(len)?).map_err(|_| DecodeError::Utf8)?.to_owned())
                }
                _ => return Err(DecodeError::Type),
            },
            FieldType::Vector { vec } => {
                let len = u32::from_le_bytes(self.array()?) as usize;
                if len > 128 { return Err(DecodeError::VectorLimit); }
                Value::Array((0..len).map(|_| self.field(vec, defs, depth + 1)).collect::<Result<_, _>>()?)
            }
            FieldType::Array { array: (element, len) } => {
                if *len > 128 { return Err(DecodeError::VectorLimit); }
                Value::Array((0..*len).map(|_| self.field(element, defs, depth + 1)).collect::<Result<_, _>>()?)
            }
            FieldType::Defined { defined } => {
                let def = defs.get(&defined.name).ok_or(DecodeError::Type)?;
                Value::Object(self.fields(&def.fields, defs, depth + 1)?)
            }
        })
    }
}
pub fn decode_native_event(program: Program, bytes: &[u8]) -> Result<NativeEvent, DecodeError> {
    if !(8..=MAX_EVENT).contains(&bytes.len()) { return Err(DecodeError::Size); }
    let r = registry();
    let key = program.key();
    let latest = &r.schemas[key];
    let current_blob = &r.blobs[key];
    let versions = std::iter::once((current_blob, latest))
        .chain(r.variants[key].iter().map(|v| (&v.blob, &v.schemas)));
    let mut last_error = DecodeError::Discriminator;
    for (blob, schemas) in versions {
        for (name, schema) in schemas {
            if !schema.discriminator.is_some_and(|d| bytes.starts_with(&d)) { continue; }
            let mut reader = Reader { bytes, pos: 8 };
            let fields = match reader.fields(&schema.fields, latest, 0) {
                Ok(fields) => fields,
                Err(e) => { last_error = e; continue; }
            };
            let opaque = program == Program::Pumpswap && blob == current_blob
                && bytes.len() - reader.pos == 8
                && match name.as_str() {
                    "SellEvent" => bytes.len() == 449,
                    "BuyEvent" => [497, 500, 508, 512, 515].contains(&bytes.len()),
                    _ => false,
                };
            if reader.pos != bytes.len() && !opaque {
                last_error = DecodeError::Trailing;
                continue;
            }
            return Ok(NativeEvent {
                program, name: name.clone(), fields, schema_blob: blob.clone(),
                payload: hex::encode(bytes),
                layout: opaque.then_some("AUDIT_OBSERVED_OPAQUE_TAIL_8"),
                opaque_tail_hex: opaque.then(|| hex::encode(&bytes[reader.pos..])),
            });
        }
    }
    Err(last_error)
}
fn admit(program: Program, bytes: &[u8], report: &mut DecodeReport) -> Option<NativeEvent> {
    match decode_native_event(program, bytes) {
        Ok(event) => Some(event),
        Err(error) => {
            let r = registry();
            let name = bytes.get(..8).and_then(|b| r.known[program.key()].get(&hex::encode(b)));
            if name.is_some_and(|n| !r.schemas[program.key()].contains_key(n) && n != "PostCompleteBuyEvent") {
                report.ignored += 1;
            } else {
                report.rejected += 1;
                if report.unknown.len() < 16 {
                    report.unknown.push(Unknown { program, payload: hex::encode(bytes), reason: error.label() });
                }
            }
            None
        }
    }
}
struct Frame<'a> { id: &'a str, events: Vec<NativeEvent> }
fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 44 && s.bytes().all(|b| b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".contains(&b))
}
pub fn decode_logs<'a>(logs: impl IntoIterator<Item = &'a str>) -> DecodeReport {
    decode_logs_with(logs, admit)
}
fn decode_logs_with<'a>(logs: impl IntoIterator<Item = &'a str>, admit_event: fn(Program, &[u8], &mut DecodeReport) -> Option<NativeEvent>) -> DecodeReport {
    let mut report = DecodeReport::default();
    let mut stack: Vec<Frame<'a>> = Vec::new();
    for line in logs {
        if line.to_ascii_lowercase().contains("log truncated") {
            report.truncated = true;
            continue;
        }
        if let Some(rest) = line.strip_prefix("Program ") {
            if let Some((id, depth)) = rest.split_once(" invoke [") {
                if valid_id(id) {
                    let depth = depth.strip_suffix(']').and_then(|s| s.parse::<usize>().ok());
                    if depth != Some(stack.len() + 1) || stack.len() >= 64 {
                        stack.clear(); report.truncated = true;
                    } else { stack.push(Frame { id, events: Vec::new() }); }
                    continue;
                }
            }
            if let Some((id, result)) = rest.split_once(' ') {
                if valid_id(id) && (result == "success" || result == "failed" || result.starts_with("failed:")) {
                    if stack.last().map(|f| f.id) != Some(id) {
                        stack.clear(); report.truncated = true; continue;
                    }
                    let frame = stack.pop().expect("checked stack");
                    if result == "success" {
                        if let Some(parent) = stack.last_mut() { parent.events.extend(frame.events); }
                        else { report.events.extend(frame.events); }
                    } else { report.failed_invocation = true; }
                    continue;
                }
            }
        }
        let Some(program) = stack.last().and_then(|f| Program::from_id(f.id)) else { continue; };
        let Some(data) = line.strip_prefix("Program data: ") else { continue; };
        if data.is_empty() || data.len() > 22_000 { continue; }
        let Ok(bytes) = STANDARD.decode(data) else {
            report.rejected += 1; continue;
        };
        if let Some(event) = admit_event(program, &bytes, &mut report) {
            stack.last_mut().expect("checked frame").events.push(event);
        }
    }
    report.truncated |= !stack.is_empty();
    report
}
pub fn decode_transaction(tx: &Value) -> DecodeReport {
    decode_transaction_with(tx, admit)
}
fn decode_transaction_with(tx: &Value, admit_event: fn(Program, &[u8], &mut DecodeReport) -> Option<NativeEvent>) -> DecodeReport {
    let Some(meta) = tx.get("meta").filter(|m| m.get("err").is_some_and(Value::is_null)) else {
        return DecodeReport::default();
    };
    let mut report = decode_logs_with(meta["logMessages"].as_array().into_iter().flatten().filter_map(Value::as_str), admit_event);
    if report.failed_invocation { return report; }
    let mut inner = Vec::new();
    for group in meta["innerInstructions"].as_array().into_iter().flatten() {
        for ix in group["instructions"].as_array().into_iter().flatten() {
            let Some(program) = ix["programId"].as_str().and_then(Program::from_id) else { continue; };
            let Some(data) = ix["data"].as_str().filter(|d| !d.is_empty() && d.len() <= 20_000) else { continue; };
            let Ok(bytes) = bs58::decode(data).into_vec() else { continue; };
            let Some(payload) = bytes.strip_prefix(&CPI) else { continue; };
            if let Some(event) = admit_event(program, payload, &mut report) { inner.push(event); }
        }
    }
    if !inner.is_empty() {
        let mut counts = HashMap::new();
        for e in &inner { *counts.entry((e.program, e.payload.clone())).or_insert(0_usize) += 1; }
        let extras = report.events.drain(..).filter(|e| {
            let count = counts.entry((e.program, e.payload.clone())).or_default();
            if *count > 0 { *count -= 1; false } else { true }
        }).collect::<Vec<_>>();
        report.mixed_order_unverified = !extras.is_empty();
        inner.extend(extras);
        report.events = inner;
    }
    report
}
/// Only admitted raw journal receipts or explicitly successful raw parsed transactions.
/// No decoding of derived native events as though they were raw wire evidence.
pub fn decode_receipt(record: &Value) -> Option<DecodeReport> {
    match record["type"].as_str() {
        Some("program_log") if record["observedSuccess"].as_bool() == Some(true)
            && record.get("err").is_some_and(Value::is_null)
            && record["logRetention"].as_str() == Some("FULL") =>
            Some(decode_logs(record["logs"].as_array()?.iter().filter_map(Value::as_str))),
        Some("transaction_detail" | "wallet_reconciliation_transaction" | "native_full_transaction") => Some(decode_transaction(record.get("rawTransaction")?)),
        _ if record.get("meta").is_some() => Some(decode_transaction(record)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    // Protocol regression bytes only, never market evidence.
    fn field(ty: &FieldType, out: &mut Vec<u8>) {
        match ty {
            FieldType::Primitive(t) => match t.as_str() {
                "pubkey" => out.extend([1;32]),
                "bool" | "u8" => out.push(0),
                "u16" => out.extend(1_u16.to_le_bytes()),
                "u64" => out.extend(u64::MAX.to_le_bytes()),
                "i64" => out.extend((-1_i64).to_le_bytes()),
                "i128" => out.extend(i128::MIN.to_le_bytes()),
                "string" => out.extend(0_u32.to_le_bytes()),
                _ => panic!("unknown fixture field"),
            },
            FieldType::Vector { .. } => out.extend(0_u32.to_le_bytes()),
            FieldType::Array { array: (element, len) } => { for _ in 0..*len { field(element, out); } }
            FieldType::Defined { .. } => panic!("fixture nested type"),
        }
    }
    fn payload(s: &Schema) -> Vec<u8> {
        let mut out = s.discriminator.unwrap().to_vec();
        for (_, t) in &s.fields { field(t, &mut out); }
        out
    }
    fn create() -> Vec<u8> { payload(&registry().schemas["pumpfun"]["CreateEvent"]) }
    fn logs(bytes: &[u8]) -> Vec<String> {
        vec![format!("Program {PUMPFUN} invoke [1]"), format!("Program data: {}", STANDARD.encode(bytes)), format!("Program {PUMPFUN} success")]
    }
    #[test]
    fn all_pinned_layouts_decode_with_exact_integer_fields() {
        for p in [Program::Pumpfun, Program::Pumpswap] {
            let r = registry();
            for s in std::iter::once(&r.schemas[p.key()]).chain(r.variants[p.key()].iter().map(|v| &v.schemas)) {
                for (name, schema) in s.iter().filter(|(_, s)| s.discriminator.is_some()) {
                    let event = decode_native_event(p, &payload(schema)).unwrap();
                    assert_eq!(&event.name, name);
                    for (name, ty) in &schema.fields {
                        if matches!(ty, FieldType::Primitive(t) if t == "u64") {
                            assert_eq!(event.fields[name], "18446744073709551615");
                        }
                    }
                }
            }
        }
    }
    #[test]
    fn wrong_program_and_trailing_bytes_rejected() {
        let mut bytes = create();
        assert!(decode_native_event(Program::Pumpswap, &bytes).is_err());
        bytes.push(9);
        assert!(decode_native_event(Program::Pumpfun, &bytes).is_err());
    }
    #[test]
    fn scoped_success_and_failed_parent() {
        let logs = logs(&create());
        assert_eq!(decode_logs(logs.iter().map(String::as_str)).events.len(), 1);
        assert!(decode_logs([logs[1].as_str()]).events.is_empty());
        assert!(decode_logs(logs[..2].iter().map(String::as_str)).truncated);
        let parent = "11111111111111111111111111111111";
        let nested = [format!("Program {parent} invoke [1]"), format!("Program {PUMPFUN} invoke [2]"), logs[1].clone(),
            logs[2].clone(), format!("Program {parent} failed: error")];
        let report = decode_logs(nested.iter().map(String::as_str));
        assert!(report.failed_invocation);
        assert!(report.events.is_empty());
    }
    #[test]
    fn cpi_occurrences_and_failed_transaction() {
        let bytes = create();
        let mut raw = CPI.to_vec(); raw.extend(&bytes);
        let ix = json!({"programId": PUMPFUN, "data":bs58::encode(raw).into_string()});
        let mut l = logs(&bytes); l.insert(2, l[1].clone());
        let mut tx = json!({"meta":{"err":null,"logMessages":l,"innerInstructions":[{"instructions":[ix.clone(),ix]}]}});
        assert_eq!(decode_transaction(&tx).events.len(), 2);
        tx["meta"]["err"] = json!({"InstructionError":[0,1]});
        assert!(decode_transaction(&tx).events.is_empty());
    }
    #[test]
    fn known_nonmarket_is_distinct_from_unknown() {
        let mut l = logs(&hex::decode("a4af574a582d213e").unwrap());
        l.insert(2, format!("Program data: {}", STANDARD.encode([0;8])));
        let report = decode_logs(l.iter().map(String::as_str));
        assert_eq!((report.ignored, report.rejected), (1,1));
        assert_eq!(report.unknown[0].reason, "UNKNOWN_DISCRIMINATOR");
    }
    #[test]
    fn missing_or_failed_receipt_is_not_admitted() {
        assert!(decode_receipt(&json!({"type":"program_log","logs":logs(&create())})).is_none());
        assert!(decode_transaction(&json!({"meta":{"logMessages":logs(&create())}})).events.is_empty());
    }
}
