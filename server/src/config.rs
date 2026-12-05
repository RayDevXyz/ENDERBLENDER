//! Runtime configuration, read from `EB_*` environment variables.

use std::{env, net::SocketAddr, path::PathBuf};

use anyhow::{Context, Result};

#[derive(Debug, Clone)]
pub struct Config {
    /// Address the HTTP server binds to (`EB_BIND`, default `0.0.0.0:8080`).
    pub bind: SocketAddr,
    /// Directory for profiles, printers and slicing jobs (`EB_DATA_DIR`, default `./data`).
    pub data_dir: PathBuf,
    /// Built web client to serve at `/` (`EB_WEB_DIR`). Optional: the API works without it.
    pub web_dir: Option<PathBuf>,
    /// Path to the slicer executable (`EB_SLICER_BIN`, default `prusa-slicer`).
    pub slicer_bin: PathBuf,
    /// How many slicing jobs may run at once (`EB_WORKERS`, default: half the CPUs).
    pub workers: usize,
    /// Upload limit for models, in MiB (`EB_MAX_UPLOAD_MB`, default 512).
    pub max_upload_mb: usize,
    /// When set, every `/api` request must carry this bearer token (`EB_AUTH_TOKEN`).
    pub auth_token: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let bind = env::var("EB_BIND")
            .unwrap_or_else(|_| "0.0.0.0:8080".into())
            .parse()
            .context("EB_BIND must be an address such as 0.0.0.0:8080")?;
        let data_dir = env::var("EB_DATA_DIR")
            .unwrap_or_else(|_| "./data".into())
            .into();
        let web_dir = match env::var("EB_WEB_DIR") {
            Ok(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
            _ => ["./web/dist", "../web/dist"]
                .iter()
                .map(PathBuf::from)
                .find(|p| p.join("index.html").exists()),
        };
        let slicer_bin = env::var("EB_SLICER_BIN")
            .unwrap_or_else(|_| "prusa-slicer".into())
            .into();
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2);
        let workers = match env::var("EB_WORKERS") {
            Ok(v) => v.parse().context("EB_WORKERS must be a number")?,
            Err(_) => (cpus / 2).max(1),
        };
        let max_upload_mb = match env::var("EB_MAX_UPLOAD_MB") {
            Ok(v) => v.parse().context("EB_MAX_UPLOAD_MB must be a number")?,
            Err(_) => 512,
        };
        let auth_token = env::var("EB_AUTH_TOKEN").ok().filter(|t| !t.is_empty());
        Ok(Self {
            bind,
            data_dir,
            web_dir,
            slicer_bin,
            workers: workers.max(1),
            max_upload_mb,
            auth_token,
        })
    }
}
