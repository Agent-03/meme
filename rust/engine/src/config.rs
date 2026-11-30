//! Strict allowlisted runtime configuration. Never expose .env contents.
use std::{collections::HashMap, net::{IpAddr, Ipv4Addr, SocketAddr}, path::Path};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("cannot parse local .env; check the file privately")]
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
}

fn number(map: &HashMap<String, String>, key: &'static str, default: usize,
          min: usize, max: usize) -> Result<usize, ConfigError> {
    match map.get(key) {
        None => Ok(default),
        Some(v) => v.parse::<usize>().ok().filter(|v| (min..=max).contains(v))
            .ok_or(ConfigError::Invalid(key)),
    }
}
const KEYS: [&str; 4] = ["PORT", "RUST_BIND", "RUST_ASYNC_WORKERS", "RUST_COMPUTE_WORKERS"];
impl Config {
    pub fn load(path: &Path) -> Result<Self, ConfigError> {
        let mut map = HashMap::new();
        if path.try_exists().map_err(|_| ConfigError::EnvFile)? {
            let iter = dotenvy::from_path_iter(path).map_err(|_| ConfigError::EnvFile)?;
            for row in iter {
                let (k, v) = row.map_err(|_| ConfigError::EnvFile)?;
                if KEYS.contains(&k.as_str()) { map.insert(k, v); }
            }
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
        Ok(Self { bind: SocketAddr::new(ip, port), async_workers, compute_workers })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aws_eight_core_defaults() {
        let c = Config::from_map(&HashMap::new(), 8).unwrap();
        assert_eq!(c.bind.to_string(), "127.0.0.1:8788");
        assert_eq!((c.async_workers, c.compute_workers), (4, 4));
    }
    #[test]
    fn invalid_config_fails_without_echoing_values() {
        for (key, value) in [("PORT", "bad"), ("RUST_BIND", "0.0.0.0"), ("RUST_ASYNC_WORKERS", "0"), ("RUST_COMPUTE_WORKERS", "33")] {
            let map = HashMap::from([(key.to_owned(), value.to_owned())]);
            assert!(Config::from_map(&map, 8).is_err());
        }
    }
    #[test]
    fn secrets_not_exposed_in_debug_config() {
        let map = HashMap::from([("HELIUS_API_KEY".into(), "private-value".into())]);
        let c = Config::from_map(&map, 8).unwrap();
        assert!(!format!("{c:?}").contains("private-value"));
    }
}
