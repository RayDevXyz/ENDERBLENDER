//! Network printers: configuration storage plus Moonraker and OctoPrint connectors.

mod moonraker;
mod octoprint;

use std::{path::PathBuf, time::Duration};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrinterKind {
    Moonraker,
    Octoprint,
}

/// A printer as stored on disk. The API key never leaves the server.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrinterConfig {
    pub id: Uuid,
    pub name: String,
    pub kind: PrinterKind,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

/// A printer as the API shows it.
#[derive(Debug, Clone, Serialize)]
pub struct PrinterView {
    pub id: Uuid,
    pub name: String,
    pub kind: PrinterKind,
    pub url: String,
    pub has_api_key: bool,
}

impl From<&PrinterConfig> for PrinterView {
    fn from(p: &PrinterConfig) -> Self {
        Self {
            id: p.id,
            name: p.name.clone(),
            kind: p.kind,
            url: p.url.clone(),
            has_api_key: p.api_key.is_some(),
        }
    }
}

/// Fields accepted when creating or updating a printer. On update, an absent `api_key` keeps
/// the stored key and an empty string removes it.
#[derive(Debug, Clone, Deserialize)]
pub struct PrinterInput {
    pub name: String,
    pub kind: PrinterKind,
    pub url: String,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Temperature {
    pub actual: f64,
    pub target: f64,
}

/// Printer state normalised across connectors.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct PrinterStatus {
    pub online: bool,
    /// Connector-specific state, e.g. `printing`, `standby`, `Operational`.
    pub state: String,
    /// 0.0-1.0 when a print is active.
    pub progress: Option<f64>,
    pub file: Option<String>,
    pub extruder: Option<Temperature>,
    pub bed: Option<Temperature>,
}

fn normalize_url(url: &str) -> Result<String> {
    let url = url.trim().trim_end_matches('/');
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        bail!("printer URL must start with http:// or https://");
    }
    Ok(url.to_string())
}

pub struct PrinterStore {
    path: PathBuf,
    printers: Mutex<Vec<PrinterConfig>>,
    http: reqwest::Client,
}

impl PrinterStore {
    pub async fn open(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let printers = match tokio::fs::read_to_string(&path).await {
            Ok(text) => serde_json::from_str(&text)
                .with_context(|| format!("parsing {}", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self {
            path,
            printers: Mutex::new(printers),
            http,
        })
    }

    async fn save(&self, printers: &[PrinterConfig]) -> Result<()> {
        let tmp = self.path.with_extension("json.tmp");
        tokio::fs::write(&tmp, serde_json::to_string_pretty(printers)?).await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await?;
        }
        tokio::fs::rename(&tmp, &self.path).await?;
        Ok(())
    }

    pub async fn list(&self) -> Vec<PrinterView> {
        self.printers
            .lock()
            .await
            .iter()
            .map(PrinterView::from)
            .collect()
    }

    pub async fn get(&self, id: Uuid) -> Option<PrinterConfig> {
        self.printers
            .lock()
            .await
            .iter()
            .find(|p| p.id == id)
            .cloned()
    }

    pub async fn create(&self, input: PrinterInput) -> Result<PrinterView> {
        let printer = PrinterConfig {
            id: Uuid::new_v4(),
            name: input.name.trim().to_string(),
            kind: input.kind,
            url: normalize_url(&input.url)?,
            api_key: input.api_key.filter(|k| !k.is_empty()),
        };
        if printer.name.is_empty() {
            bail!("printer name is required");
        }
        let mut printers = self.printers.lock().await;
        printers.push(printer.clone());
        self.save(&printers).await?;
        Ok(PrinterView::from(&printer))
    }

    pub async fn update(&self, id: Uuid, input: PrinterInput) -> Result<Option<PrinterView>> {
        let url = normalize_url(&input.url)?;
        let mut printers = self.printers.lock().await;
        let Some(p) = printers.iter_mut().find(|p| p.id == id) else {
            return Ok(None);
        };
        p.name = input.name.trim().to_string();
        p.kind = input.kind;
        p.url = url;
        if let Some(key) = input.api_key {
            p.api_key = (!key.is_empty()).then_some(key);
        }
        let view = PrinterView::from(&*p);
        self.save(&printers).await?;
        Ok(Some(view))
    }

    pub async fn delete(&self, id: Uuid) -> Result<bool> {
        let mut printers = self.printers.lock().await;
        let before = printers.len();
        printers.retain(|p| p.id != id);
        if printers.len() == before {
            return Ok(false);
        }
        self.save(&printers).await?;
        Ok(true)
    }

    pub async fn status(&self, printer: &PrinterConfig) -> PrinterStatus {
        let result = match printer.kind {
            PrinterKind::Moonraker => moonraker::status(&self.http, printer).await,
            PrinterKind::Octoprint => octoprint::status(&self.http, printer).await,
        };
        result.unwrap_or_else(|e| PrinterStatus {
            online: false,
            state: format!("{e:#}"),
            ..Default::default()
        })
    }

    /// Uploads G-code to the printer, optionally starting the print right away.
    pub async fn upload(
        &self,
        printer: &PrinterConfig,
        gcode: PathBuf,
        file_name: &str,
        start: bool,
    ) -> Result<()> {
        match printer.kind {
            PrinterKind::Moonraker => {
                moonraker::upload(&self.http, printer, gcode, file_name, start).await
            }
            PrinterKind::Octoprint => {
                octoprint::upload(&self.http, printer, gcode, file_name, start).await
            }
        }
    }
}

/// Streams a file as a multipart part without loading it into memory.
async fn file_part(path: PathBuf, file_name: &str) -> Result<reqwest::multipart::Part> {
    let file = tokio::fs::File::open(&path).await?;
    let len = file.metadata().await?.len();
    let stream = tokio_util::io::ReaderStream::new(file);
    Ok(
        reqwest::multipart::Part::stream_with_length(reqwest::Body::wrap_stream(stream), len)
            .file_name(file_name.to_string())
            .mime_str("text/x.gcode")?,
    )
}

async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    let body: String = body.chars().take(300).collect();
    bail!("printer answered {status}: {body}")
}
