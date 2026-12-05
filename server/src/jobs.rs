//! Slicing job queue.
//!
//! Each job owns a directory under `data/jobs/<id>/` holding the uploaded model, the merged
//! config, the slicer log, the G-code and `job.json`. Jobs run on a bounded pool (one slicer
//! process per permit) and every state change is broadcast to WebSocket subscribers.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::{Semaphore, broadcast};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    gcode::{self, GcodeStats},
    profiles::Settings,
    slicer::{SliceRequest, Slicer},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl JobState {
    pub fn is_finished(self) -> bool {
        matches!(
            self,
            JobState::Done | JobState::Failed | JobState::Cancelled
        )
    }
}

/// Which profiles a job was sliced with, kept for display and re-slicing.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JobProfiles {
    pub printer: String,
    pub print: String,
    pub filament: String,
    #[serde(default)]
    pub overrides: Settings,
    /// The slicer placed the objects itself instead of keeping their coordinates.
    #[serde(default)]
    pub arrange: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: Uuid,
    pub name: String,
    pub state: JobState,
    pub progress: u8,
    pub message: String,
    pub created_at: u64,
    pub finished_at: Option<u64>,
    pub profiles: JobProfiles,
    pub stats: Option<GcodeStats>,
    pub error: Option<String>,
}

struct Entry {
    job: Job,
    cancel: CancellationToken,
}

#[derive(Clone)]
pub struct JobManager {
    root: PathBuf,
    jobs: Arc<Mutex<HashMap<Uuid, Entry>>>,
    events: broadcast::Sender<Job>,
    permits: Arc<Semaphore>,
    slicer: Arc<Slicer>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl JobManager {
    /// Opens the job directory, reloading finished jobs from earlier runs. Jobs that were
    /// queued or running when the server stopped are marked failed.
    pub async fn open(root: impl Into<PathBuf>, slicer: Slicer, workers: usize) -> Result<Self> {
        let root = root.into();
        tokio::fs::create_dir_all(&root).await?;
        let mut jobs = HashMap::new();
        let mut rd = tokio::fs::read_dir(&root).await?;
        while let Some(entry) = rd.next_entry().await? {
            let Ok(text) = tokio::fs::read_to_string(entry.path().join("job.json")).await else {
                continue;
            };
            let Ok(mut job) = serde_json::from_str::<Job>(&text) else {
                continue;
            };
            if !job.state.is_finished() {
                job.state = JobState::Failed;
                job.error = Some("the server restarted before this job finished".into());
                job.finished_at = Some(now());
            }
            jobs.insert(
                job.id,
                Entry {
                    job,
                    cancel: CancellationToken::new(),
                },
            );
        }
        let (events, _) = broadcast::channel(256);
        Ok(Self {
            root,
            jobs: Arc::new(Mutex::new(jobs)),
            events,
            permits: Arc::new(Semaphore::new(workers)),
            slicer: Arc::new(slicer),
        })
    }

    pub fn slicer(&self) -> &Slicer {
        &self.slicer
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Job> {
        self.events.subscribe()
    }

    /// Reserves an id and an empty directory for a job's inputs.
    pub async fn allocate(&self) -> Result<(Uuid, PathBuf)> {
        let id = Uuid::new_v4();
        let dir = self.dir(id);
        tokio::fs::create_dir_all(&dir).await?;
        Ok((id, dir))
    }

    /// Releases a directory from [`allocate`](Self::allocate) whose job was never submitted.
    pub async fn discard(&self, id: Uuid) {
        tokio::fs::remove_dir_all(self.dir(id)).await.ok();
    }

    fn dir(&self, id: Uuid) -> PathBuf {
        self.root.join(id.to_string())
    }

    /// Queues a job whose model has already been written into its directory.
    pub fn submit(
        &self,
        id: Uuid,
        name: String,
        model: PathBuf,
        profiles: JobProfiles,
        settings: Settings,
    ) -> Job {
        let arrange = profiles.arrange;
        let job = Job {
            id,
            name,
            state: JobState::Queued,
            progress: 0,
            message: "Queued".into(),
            created_at: now(),
            finished_at: None,
            profiles,
            stats: None,
            error: None,
        };
        let cancel = CancellationToken::new();
        self.jobs.lock().unwrap().insert(
            id,
            Entry {
                job: job.clone(),
                cancel: cancel.clone(),
            },
        );
        self.publish(id);

        let this = self.clone();
        tokio::spawn(async move { this.run(id, model, settings, arrange, cancel).await });
        job
    }

    async fn run(
        &self,
        id: Uuid,
        model: PathBuf,
        settings: Settings,
        arrange: bool,
        cancel: CancellationToken,
    ) {
        let _permit = tokio::select! {
            permit = self.permits.clone().acquire_owned() => permit.expect("semaphore closed"),
            _ = cancel.cancelled() => return self.finish(id, Err(anyhow::anyhow!("cancelled"))).await,
        };
        self.update(id, |j| {
            j.state = JobState::Running;
            j.message = "Starting slicer".into();
        });

        let dir = self.dir(id);
        let progress = |pct: u8, msg: &str| {
            self.update(id, |j| {
                j.progress = pct;
                j.message = msg.to_string();
            })
        };
        let result = self
            .slicer
            .slice(
                SliceRequest {
                    model: &model,
                    settings: &settings,
                    workdir: &dir,
                    arrange,
                },
                &progress,
                &cancel,
            )
            .await;
        let result = match result {
            Ok(gcode) => match gcode::read_stats(&gcode)
                .await
                .context("reading G-code statistics")
            {
                Ok(stats) => match gcode::check_fits(
                    &stats,
                    settings.get("bed_shape").map(String::as_str),
                    settings.get("max_print_height").map(String::as_str),
                ) {
                    // The CLI exports off-plate prints; refuse to hand them to a printer.
                    Some(problem) => {
                        tokio::fs::remove_file(&gcode).await.ok();
                        Err(anyhow::anyhow!(problem))
                    }
                    None => Ok(stats),
                },
                Err(e) => Err(e),
            },
            Err(e) => Err(e),
        };
        self.finish(id, result).await;
    }

    async fn finish(&self, id: Uuid, result: Result<GcodeStats>) {
        self.update(id, |j| {
            j.finished_at = Some(now());
            match result {
                Ok(stats) => {
                    j.state = JobState::Done;
                    j.progress = 100;
                    j.message = "Done".into();
                    j.stats = Some(stats);
                }
                Err(e) if e.to_string() == "cancelled" => {
                    j.state = JobState::Cancelled;
                    j.message = "Cancelled".into();
                }
                Err(e) => {
                    j.state = JobState::Failed;
                    j.message = "Failed".into();
                    j.error = Some(format!("{e:#}"));
                }
            }
        });
        self.persist(id).await;
    }

    fn update(&self, id: Uuid, f: impl FnOnce(&mut Job)) {
        if let Some(entry) = self.jobs.lock().unwrap().get_mut(&id) {
            f(&mut entry.job);
        }
        self.publish(id);
    }

    fn publish(&self, id: Uuid) {
        if let Some(job) = self.get(id) {
            let _ = self.events.send(job);
        }
    }

    async fn persist(&self, id: Uuid) {
        if let Some(job) = self.get(id)
            && let Ok(text) = serde_json::to_string_pretty(&job)
            && let Err(e) = tokio::fs::write(self.dir(id).join("job.json"), text).await
        {
            tracing::warn!(%id, "could not save job: {e}");
        }
    }

    pub fn get(&self, id: Uuid) -> Option<Job> {
        self.jobs.lock().unwrap().get(&id).map(|e| e.job.clone())
    }

    pub fn list(&self) -> Vec<Job> {
        let mut jobs: Vec<Job> = self
            .jobs
            .lock()
            .unwrap()
            .values()
            .map(|e| e.job.clone())
            .collect();
        jobs.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        jobs
    }

    /// Requests cancellation; returns false for unknown or already-finished jobs.
    pub fn cancel(&self, id: Uuid) -> bool {
        let jobs = self.jobs.lock().unwrap();
        match jobs.get(&id) {
            Some(e) if !e.job.state.is_finished() => {
                e.cancel.cancel();
                true
            }
            _ => false,
        }
    }

    /// Deletes a finished job and its files. Running jobs must be cancelled first.
    pub async fn delete(&self, id: Uuid) -> Result<bool> {
        {
            let mut jobs = self.jobs.lock().unwrap();
            match jobs.get(&id) {
                None => return Ok(false),
                Some(e) if !e.job.state.is_finished() => {
                    anyhow::bail!("cancel the job before deleting it")
                }
                Some(_) => {
                    jobs.remove(&id);
                }
            }
        }
        tokio::fs::remove_dir_all(self.dir(id)).await.ok();
        Ok(true)
    }

    pub fn file(&self, id: Uuid, name: &str) -> PathBuf {
        self.dir(id).join(name)
    }

    pub fn gcode_path(&self, id: Uuid) -> Option<PathBuf> {
        let job = self.get(id)?;
        (job.state == JobState::Done).then(|| self.file(id, "output.gcode"))
    }
}

pub fn model_file_name(dir: &Path, ext: &str) -> PathBuf {
    dir.join(format!("model.{ext}"))
}
