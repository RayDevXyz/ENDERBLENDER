//! OctoPrint connector: <https://docs.octoprint.org/en/master/api/>.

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
    let timeout = std::time::Duration::from_secs(5);
    let job: Value = check(
        request(http, reqwest::Method::GET, p, "/api/job")
            .timeout(timeout)
            .send()
            .await?,
    )
    .await?
    .json()
    .await?;
    // `/api/printer` answers 409 while OctoPrint is not connected to the printer.
    let printer = request(http, reqwest::Method::GET, p, "/api/printer")
        .timeout(timeout)
        .send()
        .await?;
    let printer: Value = if printer.status().is_success() {
        printer.json().await?
    } else {
        Value::Null
    };
    Ok(parse_status(&job, &printer))
}

pub(super) fn parse_status(job: &Value, printer: &Value) -> PrinterStatus {
    let temp = |obj: &Value| {
        Some(Temperature {
            actual: obj.get("actual")?.as_f64()?,
            target: obj.get("target")?.as_f64()?,
        })
    };
    let state = job["state"].as_str().unwrap_or("unknown").to_string();
    PrinterStatus {
        online: true,
        progress: job["progress"]["completion"].as_f64().map(|c| c / 100.0),
        file: job["job"]["file"]["name"].as_str().map(str::to_string),
        extruder: temp(&printer["temperature"]["tool0"]),
        bed: temp(&printer["temperature"]["bed"]),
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
    let flag = if start { "true" } else { "false" };
    let form = reqwest::multipart::Form::new()
        .text("select", flag)
        .text("print", flag)
        .part("file", file_part(gcode, file_name).await?);
    check(
        request(http, reqwest::Method::POST, p, "/api/files/local")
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
    fn parses_job_and_printer() {
        let job = serde_json::json!({
            "state": "Printing",
            "job": {"file": {"name": "part.gcode"}},
            "progress": {"completion": 25.0}
        });
        let printer = serde_json::json!({
            "temperature": {"tool0": {"actual": 200.0, "target": 210.0}, "bed": {"actual": 55.0, "target": 60.0}}
        });
        let s = parse_status(&job, &printer);
        assert_eq!(s.state, "Printing");
        assert_eq!(s.progress, Some(0.25));
        assert_eq!(
            s.bed,
            Some(Temperature {
                actual: 55.0,
                target: 60.0
            })
        );
        assert_eq!(parse_status(&job, &Value::Null).extruder, None);
    }
}
