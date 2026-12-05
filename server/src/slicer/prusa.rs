//! PrusaSlicer CLI backend (`prusa-slicer --export-gcode`).
//!
//! The CLI prints progress lines such as `45 => Generating perimeters`; those are forwarded
//! as job progress. `--dont-arrange` keeps the object positions chosen on the web build plate.

use std::{collections::VecDeque, path::PathBuf, process::Stdio};

use anyhow::{Context, Result, bail};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::Command,
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

use super::{ProgressFn, SliceRequest};
use crate::profiles::write_ini;

pub struct PrusaSlicer {
    bin: PathBuf,
}

impl PrusaSlicer {
    pub fn new(bin: impl Into<PathBuf>) -> Self {
        Self { bin: bin.into() }
    }

    pub async fn version(&self) -> Option<String> {
        let out = Command::new(&self.bin).arg("--help").output().await.ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        text.lines()
            .next()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
    }

    pub async fn slice(
        &self,
        req: SliceRequest<'_>,
        progress: ProgressFn<'_>,
        cancel: &CancellationToken,
    ) -> Result<PathBuf> {
        let config = req.workdir.join("config.ini");
        let output = req.workdir.join("output.gcode");
        tokio::fs::write(&config, write_ini(req.settings)).await?;

        let mut cmd = Command::new(&self.bin);
        cmd.arg("--export-gcode");
        if !req.arrange {
            // Keep the positions chosen on the web build plate.
            cmd.arg("--dont-arrange");
        }
        let mut child = cmd
            .arg("--load")
            .arg(&config)
            .arg("--output")
            .arg(&output)
            .arg(req.model)
            .current_dir(req.workdir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("starting slicer `{}`", self.bin.display()))?;

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        spawn_line_reader(child.stdout.take().expect("piped stdout"), tx.clone());
        spawn_line_reader(child.stderr.take().expect("piped stderr"), tx);

        let mut tail: VecDeque<String> = VecDeque::with_capacity(40);
        let mut log = String::new();
        let status = loop {
            tokio::select! {
                Some(line) = rx.recv() => {
                    log.push_str(&line);
                    log.push('\n');
                    if let Some((pct, msg)) = parse_progress(&line) {
                        progress(pct, msg);
                    }
                    if tail.len() == 40 { tail.pop_front(); }
                    tail.push_back(line);
                }
                status = child.wait() => break status?,
                _ = cancel.cancelled() => {
                    child.kill().await.ok();
                    bail!("cancelled");
                }
            }
        };
        // Drain whatever the readers still hold after exit.
        while let Ok(line) = rx.try_recv() {
            log.push_str(&line);
            log.push('\n');
            tail.push_back(line);
        }
        tokio::fs::write(req.workdir.join("slicer.log"), &log)
            .await
            .ok();

        if !status.success() || !output.exists() {
            let detail: Vec<_> = tail
                .iter()
                .filter(|l| parse_progress(l).is_none())
                .cloned()
                .collect();
            bail!("slicer exited with {status}: {}", detail.join("\n").trim());
        }
        Ok(output)
    }
}

fn spawn_line_reader(
    stream: impl AsyncRead + Unpin + Send + 'static,
    tx: mpsc::UnboundedSender<String>,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
}

/// Parses `NN => message` progress lines.
fn parse_progress(line: &str) -> Option<(u8, &str)> {
    let (pct, msg) = line.split_once(" => ")?;
    let pct: u8 = pct.trim().parse().ok()?;
    Some((pct.min(100), msg.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_progress_lines() {
        assert_eq!(
            parse_progress("45 => Generating perimeters"),
            Some((45, "Generating perimeters"))
        );
        assert_eq!(parse_progress("Slicing result exported to out.gcode"), None);
        assert_eq!(parse_progress("foo => bar"), None);
    }
}
