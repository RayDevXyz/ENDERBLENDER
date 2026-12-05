//! Slicing backends.
//!
//! Phase 1 drives a slicer's command-line interface as a subprocess, which keeps the engine
//! (and its AGPL licence) at arm's length and lets the engine be upgraded independently.
//! Each backend turns a model file plus a merged settings map into G-code.

mod prusa;

use std::path::{Path, PathBuf};

use anyhow::Result;
use tokio_util::sync::CancellationToken;

use crate::profiles::Settings;

pub use prusa::PrusaSlicer;

/// Model formats the CLI backends accept directly.
pub const MODEL_EXTENSIONS: &[&str] = &["stl", "3mf", "obj", "step", "stp"];

pub struct SliceRequest<'a> {
    pub model: &'a Path,
    pub settings: &'a Settings,
    /// Scratch directory owned by the job; the backend writes its config and output here.
    pub workdir: &'a Path,
    /// Let the slicer centre and arrange the objects instead of keeping their coordinates.
    pub arrange: bool,
}

/// Progress callback: percentage (0-100) and a human-readable stage.
pub type ProgressFn<'a> = &'a (dyn Fn(u8, &str) + Send + Sync);

pub enum Slicer {
    Prusa(PrusaSlicer),
}

impl Slicer {
    pub fn name(&self) -> &'static str {
        match self {
            Slicer::Prusa(_) => "prusaslicer-cli",
        }
    }

    pub async fn version(&self) -> Option<String> {
        match self {
            Slicer::Prusa(s) => s.version().await,
        }
    }

    /// Slices `req.model`; returns the path of the written G-code.
    pub async fn slice(
        &self,
        req: SliceRequest<'_>,
        progress: ProgressFn<'_>,
        cancel: &CancellationToken,
    ) -> Result<PathBuf> {
        match self {
            Slicer::Prusa(s) => s.slice(req, progress, cancel).await,
        }
    }
}
