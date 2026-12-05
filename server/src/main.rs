//! EnderBlender server: slicing jobs, profiles and printer connectors behind one HTTP API,
//! plus the built web client.

mod api;
mod config;
mod gcode;
mod jobs;
mod printers;
mod profiles;
mod slicer;

#[cfg(test)]
mod tests;

use std::sync::Arc;

use anyhow::Result;
use tower_http::{
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing_subscriber::EnvFilter;

use crate::{
    api::AppState,
    config::Config,
    jobs::JobManager,
    printers::PrinterStore,
    profiles::ProfileStore,
    slicer::{PrusaSlicer, Slicer},
};

pub async fn build_state(config: &Config) -> Result<Arc<AppState>> {
    tokio::fs::create_dir_all(&config.data_dir).await?;
    let slicer = Slicer::Prusa(PrusaSlicer::new(&config.slicer_bin));
    Ok(Arc::new(AppState {
        profiles: ProfileStore::open(config.data_dir.join("profiles")).await?,
        printers: PrinterStore::open(config.data_dir.join("printers.json")).await?,
        jobs: JobManager::open(config.data_dir.join("jobs"), slicer, config.workers).await?,
        auth_token: config.auth_token.clone(),
    }))
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,tower_http=info".into()),
        )
        .init();

    let config = Config::from_env()?;
    let state = build_state(&config).await?;
    match state.jobs.slicer().version().await {
        Some(v) => tracing::info!("slicer: {v}"),
        None => tracing::warn!(
            "slicer `{}` did not answer; slicing jobs will fail",
            config.slicer_bin.display()
        ),
    }

    let mut app = api::router(state, config.max_upload_mb);
    if let Some(web) = &config.web_dir {
        tracing::info!("serving web client from {}", web.display());
        app = app
            .fallback_service(ServeDir::new(web).fallback(ServeFile::new(web.join("index.html"))));
    }
    let app = app.layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    tracing::info!("listening on http://{}", config.bind);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    let ctrl_c = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("signal handler");
        tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    ctrl_c.await.ok();
}
