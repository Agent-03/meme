//! Strict allowlisted runtime configuration. Never expose .env contents.
use std::{fs, collections::HashMap, net::{IpAddr, Ipv4Addr, SocketAddr}, path::{Path, PathBuf}};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("cannot read local .env; check file permissions privately")]
    EnvFile,
    #[error("invalid {0}")]
    Invalid(&'static str),
    #[error("RUST_BIND must be a loopback address")]
    PublicBind,
}
#[derive(Clone, Debug)]
pub struct Config {
    pub bind: SocketAddr,
    pub async_workers: usize,
    pub compute_workers: usize,
    pub storage_directory: PathBuf,
    pub storage_queue_batches: usize,
    pub live: Option<crate::ingestion::Settings>,
    pub hot_limits: crate::hot_memory::Limits,
    pub wallet_state_directory: Option<PathBuf>,
    pub participant_state_directory: Option<PathBuf>,
}

fn number(map: &HashMap<String, String>, key: &'static str, default: usize,
          min: usize, max: usize) -> Result<usize, ConfigError> {
    match map.get(key) {
        None => Ok(default),
        Some(v) => v.parse::<usize>().ok().filter(|v| (min..=max).contains(v))
            .ok_or(ConfigError::Invalid(key)),
    }
}
const KEYS: [&str; 22] = ["PORT", "RUST_BIND", "RUST_ASYNC_WORKERS", "RUST_COMPUTE_WORKERS",
    "RUST_STORAGE_DIR", "RUST_STORAGE_QUEUE_BATCHES", "RUST_LIVE_ENABLED", "RUST_HELIUS_MODE",
    "HELIUS_API_KEY", "RUST_RPC_PER_MINUTE", "RUST_RPC_SAMPLE_EVERY",
    "RUST_WALLET_TARGET_COHORT", "RUST_WALLET_TARGET_PER_MINUTE", "RUST_WALLET_TARGET_MAX_REQUESTS",
    "RUST_HOT_SIGNATURES","RUST_HOT_CANDIDATES","RUST_HOT_CANONICAL","RUST_HOT_IDENTITIES","RUST_HOT_POOLS","RUST_HOT_ORACLES","RUST_WALLET_STATE_DIR","RUST_PARTICIPANT_STATE_DIR"];
// Parse only settings used by this phase; unrelated legacy lines and secrets
// cannot cause a syntax error. No interpolation, execution, or logging.
fn parse_local_env(content: &str) -> Result<HashMap<String, String>, ConfigError> {
    let mut map = HashMap::new();
    for line in content.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        let line = line.strip_prefix("export ").unwrap_or(line).trim_start();
        if line.starts_with('#') || line.is_empty() { continue; }
        let Some((key, raw)) = line.split_once('=') else {
            if let Some(key) = KEYS.iter().find(|&&k| line == k || line.strip_prefix(k).is_some_and(|rest| rest.starts_with(char::is_whitespace))) {
                return Err(ConfigError::Invalid(key));
            }
            continue;
        };
        let key = key.trim();
        let Some(&key) = KEYS.iter().find(|&&k| k == key) else { continue; };
        let raw = raw.trim();
        let value = if let Some(quote) = raw.chars().next().filter(|c| *c == '\'' || *c == '"') {
            let rest = &raw[1..];
            let end = rest.find(quote).ok_or(ConfigError::Invalid(key))?;
            let tail = rest[end + 1..].trim();
            if !tail.is_empty() && !tail.starts_with('#') { return Err(ConfigError::Invalid(key)); }
            &rest[..end]
        } else {
            let comment = raw.char_indices().find(|&(i, c)| c == '#' && (i == 0 || raw[..i].ends_with(char::is_whitespace))).map(|(i, _)| i).unwrap_or(raw.len());
            raw[..comment].trim_end()
        };
        // Preserve the legacy first-value precedence, unless empty.
        let entry = map.entry(key.to_owned()).or_insert_with(String::new);
        if entry.is_empty() { *entry = value.to_owned(); }
    }
    Ok(map)
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, ConfigError> {
        let mut map = HashMap::new();
        match fs::read_to_string(path) {
            Ok(content) => map.extend(parse_local_env(&content)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(ConfigError::EnvFile),
        }
        for key in KEYS {
            match std::env::var(key) {
                Ok(v) => { map.insert(key.to_owned(), v); }
                Err(std::env::VarError::NotPresent) => (),
                Err(_) => return Err(ConfigError::Invalid(key)),
            }
        }
        Self::from_map(&map, std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1))
    }

    pub fn from_map(map: &HashMap<String, String>, cpus: usize) -> Result<Self, ConfigError> {
        let ip = match map.get("RUST_BIND") {
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
            Some(v) => v.parse::<IpAddr>().map_err(|_| ConfigError::Invalid("RUST_BIND"))?,
        };
        if !ip.is_loopback() { return Err(ConfigError::PublicBind); }
        // Port zero is allowed for isolated tests and intentionally ephemeral starts.
        let port = number(map, "PORT", 8788, 0, 65535)? as u16;
        if port != 0 && port < 1025 { return Err(ConfigError::Invalid("PORT")); }
        let async_workers = number(map, "RUST_ASYNC_WORKERS", cpus.clamp(1, 4), 1, 32)?;
        let compute_workers = number(map, "RUST_COMPUTE_WORKERS", cpus.saturating_sub(async_workers).clamp(1, 8), 1, 32)?;
        let storage_directory = match map.get("RUST_STORAGE_DIR") {
            Some(v) if v.is_empty() => return Err(ConfigError::Invalid("RUST_STORAGE_DIR")),
            Some(v) => PathBuf::from(v),
            None => PathBuf::from(".data/rust3"),
        };
        let storage_queue_batches = number(map, "RUST_STORAGE_QUEUE_BATCHES", 8, 1, 32)?;
        let enabled = match map.get("RUST_LIVE_ENABLED").map(String::as_str) {
            None | Some("0" | "false") => false,
            Some("1" | "true") => true,
            _ => return Err(ConfigError::Invalid("RUST_LIVE_ENABLED")),
        };
        let live = if enabled {
            let key = map.get("HELIUS_API_KEY").filter(|v| !v.is_empty() && v.len() <= 256
                && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
                .ok_or(ConfigError::Invalid("HELIUS_API_KEY"))?.clone();
            let mode = match map.get("RUST_HELIUS_MODE").map(String::as_str) {
                None | Some("logs") => crate::ingestion::Mode::Logs,
                Some("full") => crate::ingestion::Mode::Full,
                _ => return Err(ConfigError::Invalid("RUST_HELIUS_MODE")),
            };
            let target_per_minute=number(map,"RUST_WALLET_TARGET_PER_MINUTE",0,0,60)?;
            let target_max_requests=number(map,"RUST_WALLET_TARGET_MAX_REQUESTS",0,0,1000)?;
            let target_wallets=match map.get("RUST_WALLET_TARGET_COHORT"){
                None if target_per_minute==0&&target_max_requests==0=>std::collections::HashSet::new(),
                Some(file) if target_per_minute>0&&target_max_requests>0&&mode==crate::ingestion::Mode::Logs=>{
                    crate::ingestion::load_target_cohort(Path::new(file)).map_err(|_|ConfigError::Invalid("RUST_WALLET_TARGET_COHORT"))?
                }
                _=>return Err(ConfigError::Invalid("RUST_WALLET_TARGET_COHORT")),
            };
            Some(crate::ingestion::Settings {
                key, mode,
                rpc_per_minute: number(map, "RUST_RPC_PER_MINUTE", 600, 0, 6000)?,
                sample_every: number(map, "RUST_RPC_SAMPLE_EVERY", 512, 1, 1_000_000)?,
                target_wallets,target_per_minute,target_max_requests,
            })
        } else { None };
        let d=crate::hot_memory::Limits::default();
        let hot_limits=crate::hot_memory::Limits{
            signatures:number(map,"RUST_HOT_SIGNATURES",d.signatures,1_000,2_000_000)?,
            candidates:number(map,"RUST_HOT_CANDIDATES",d.candidates,1_000,1_000_000)?,
            canonical:number(map,"RUST_HOT_CANONICAL",d.canonical,1_000,1_000_000)?,
            identities:number(map,"RUST_HOT_IDENTITIES",d.identities,100,200_000)?,
            pools:number(map,"RUST_HOT_POOLS",d.pools,100,200_000)?,
            oracles:number(map,"RUST_HOT_ORACLES",d.oracles,100,65_536)?,
        };
        let wallet_state_directory=match map.get("RUST_WALLET_STATE_DIR"){None=>None,Some(v) if !v.is_empty()&&Path::new(v).is_absolute()=>Some(PathBuf::from(v)),_=>return Err(ConfigError::Invalid("RUST_WALLET_STATE_DIR"))};
        let participant_state_directory=match map.get("RUST_PARTICIPANT_STATE_DIR"){None=>None,Some(v) if !v.is_empty()&&Path::new(v).is_absolute()=>Some(PathBuf::from(v)),_=>return Err(ConfigError::Invalid("RUST_PARTICIPANT_STATE_DIR"))};
        Ok(Self { bind: SocketAddr::new(ip, port), async_workers, compute_workers, storage_directory, storage_queue_batches, live, hot_limits,wallet_state_directory,participant_state_directory })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wallet_state_requires_explicit_absolute_path(){
        let mut map=HashMap::new();assert!(Config::from_map(&map,8).unwrap().wallet_state_directory.is_none());
        map.insert("RUST_WALLET_STATE_DIR".into(),"relative".into());assert!(Config::from_map(&map,8).is_err());
        map.insert("RUST_WALLET_STATE_DIR".into(),"/srv/meme-radar/research/wallet-state".into());assert!(Config::from_map(&map,8).unwrap().wallet_state_directory.is_some());
    }
    #[test]
    fn aws_eight_core_defaults() {
        let c = Config::from_map(&HashMap::new(), 8).unwrap();
        assert_eq!(c.bind.to_string(), "127.0.0.1:8788");
        assert_eq!((c.async_workers, c.compute_workers), (4, 4));
        assert_eq!((c.hot_limits.signatures,c.hot_limits.candidates,c.hot_limits.canonical),(500_000,200_000,250_000));
    }
    #[test]
    fn invalid_config_fails_without_echoing_values() {
        for (key, value) in [("PORT", "bad"), ("RUST_BIND", "0.0.0.0"), ("RUST_ASYNC_WORKERS", "0"), ("RUST_COMPUTE_WORKERS", "33")] {
            let map = HashMap::from([(key.to_owned(), value.to_owned())]);
            assert!(Config::from_map(&map, 8).is_err());
        }
    }
    #[test]
    fn legacy_env_ignores_unrelated_syntax_and_preserves_settings() {
        let content = "\u{feff}# old config\r\nMI_LEGACY_SECRET='unclosed\r\nMI_NATIVE_QUOTE_ORACLES=[{ malformed legacy JSON }]\r\nPORT=8788 # local\r\nPORT=9999\r\nexport RUST_ASYNC_WORKERS=\"4\" # workers\r\nRUST_COMPUTE_WORKERS='4'\r\n";
        let map = parse_local_env(content).unwrap();
        assert_eq!(map.len(), 3);
        let c = Config::from_map(&map, 8).unwrap();
        assert_eq!(c.bind.port(), 8788);
        assert_eq!((c.async_workers, c.compute_workers), (4, 4));
    }
    #[test]
    fn invalid_recognized_settings_fail_without_echoing_values() {
        for content in ["PORT='unclosed", "PORT 8788", "PORT=\"8788\" junk"] {
            assert!(matches!(parse_local_env(content), Err(ConfigError::Invalid("PORT"))));
        }
        let map = parse_local_env("PORT=not-a-port").unwrap();
        assert!(Config::from_map(&map, 8).is_err());
    }
    #[test]
    fn live_requires_explicit_enable_and_redacts_key() {
        let mut map = HashMap::from([("HELIUS_API_KEY".into(),"private-value".into())]);
        assert!(Config::from_map(&map,8).unwrap().live.is_none());
        map.insert("RUST_LIVE_ENABLED".into(),"1".into());
        let config = Config::from_map(&map,8).unwrap();
        assert!(config.live.is_some());
        assert!(!format!("{config:?}").contains("private-value"));
        map.remove("HELIUS_API_KEY");
        assert!(Config::from_map(&map,8).is_err());
    }
    #[test]
    fn targeted_recovery_requires_explicit_cohort_and_budget(){
        let mut map=HashMap::from([("HELIUS_API_KEY".into(),"private-value".into()),("RUST_LIVE_ENABLED".into(),"1".into())]);
        let s=Config::from_map(&map,8).unwrap().live.unwrap();
        assert!(s.target_wallets.is_empty());assert_eq!(s.target_max_requests,0);
        map.insert("RUST_WALLET_TARGET_PER_MINUTE".into(),"6".into());
        assert!(Config::from_map(&map,8).is_err());
    }
    #[test]
    fn secrets_not_exposed_in_debug_config() {
        let map = HashMap::from([("HELIUS_API_KEY".into(), "private-value".into())]);
        let c = Config::from_map(&map, 8).unwrap();
        assert!(!format!("{c:?}").contains("private-value"));
    }
}
