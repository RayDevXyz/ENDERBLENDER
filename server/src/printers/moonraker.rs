//! Moonraker (Klipper) connector: <https://moonraker.readthedocs.io/en/latest/web_api/>.

use std::path::PathBuf;

use anyhow::Result;
use serde_json::Value;

use super::{PrinterConfig, PrinterStatus, Temperature, check, file_part};

fn request(
    http: &reqwest::Client,
    method: reqwest::Method,
    p: &PrinterConfig,
    path: &str,
) -> reqwest::RequestBuilder {
    let req = http.request(method, format!("{}{path}", p.url));
    match &p.api_key {
        Some(key) => req.header("X-Api-Key", key),
        None => req,
    }
}

pub async fn status(http: &reqwest::Client, p: &PrinterConfig) -> Result<PrinterStatus> {
    let resp = request(
        http,
        reqwest::Method::GET,
        p,
        "/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed",
    )
    .timeout(std::time::Duration::from_secs(5))
    .send()
    .await?;
    let body: Value = check(resp).await?.json().await?;
    Ok(parse_status(&body["result"]["status"]))
}

pub(super) fn parse_status(s: &Value) -> PrinterStatus {
    let temp = |obj: &Value| {
        Some(Temperature {
            actual: obj.get("temperature")?.as_f64()?,
            target: obj.get("target")?.as_f64()?,
        })
    };
    let state = s["print_stats"]["state"]
        .as_str()
        .unwrap_or("unknown")
        .to_string();
    let active = matches!(state.as_str(), "printing" | "paused");
    PrinterStatus {
        online: true,
        progress: if active {
            s["virtual_sdcard"]["progress"].as_f64()
        } else {
            None
        },
        file: s["print_stats"]["filename"]
            .as_str()
            .filter(|f| !f.is_empty())
            .map(str::to_string),
        extruder: temp(&s["extruder"]),
        bed: temp(&s["heater_bed"]),
        state,
    }
}

pub async fn upload(
    http: &reqwest::Client,
    p: &PrinterConfig,
    gcode: PathBuf,
    file_name: &str,
    start: bool,
) -> Result<()> {
    let form = reqwest::multipart::Form::new()
        .text("root", "gcodes")
        .text("print", if start { "true" } else { "false" })
        .part("file", file_part(gcode, file_name).await?);
    check(
        request(http, reqwest::Method::POST, p, "/server/files/upload")
            .multipart(form)
            .send()
            .await?,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_query_result() {
        let v: Value = serde_json::json!({
            "print_stats": {"state": "printing", "filename": "part.gcode"},
            "virtual_sdcard": {"progress": 0.42},
            "extruder": {"temperature": 214.8, "target": 215.0},
            "heater_bed": {"temperature": 60.1, "target": 60.0}
        });
        let s = parse_status(&v);
        assert_eq!(s.state, "printing");
        assert_eq!(s.progress, Some(0.42));
        assert_eq!(s.file.as_deref(), Some("part.gcode"));
        assert_eq!(
            s.extruder,
            Some(Temperature {
                actual: 214.8,
                target: 215.0
            })
        );
    }
}
