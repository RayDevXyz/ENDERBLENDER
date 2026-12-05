//! HTTP + WebSocket API. See `docs/API.md` for the endpoint reference.

use std::{path::PathBuf, sync::Arc};

use axum::{
    Json, Router,
    body::Body,
    extract::{
        DefaultBodyLimit, Multipart, Path, Request, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::{
    jobs::{JobManager, JobProfiles, model_file_name},
    printers::{PrinterInput, PrinterStore},
    profiles::{self, ProfileKind, ProfileStore, Settings},
    slicer::MODEL_EXTENSIONS,
};

pub struct AppState {
    pub profiles: ProfileStore,
    pub printers: PrinterStore,
    pub jobs: JobManager,
    pub auth_token: Option<String>,
}

type Shared = State<Arc<AppState>>;

pub struct ApiError(StatusCode, String);

impl ApiError {
    fn bad_request(msg: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, msg.into())
    }
    fn not_found(what: &str) -> Self {
        Self(StatusCode::NOT_FOUND, format!("{what} not found"))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"))
    }
}

type ApiResult<T> = Result<T, ApiError>;

pub fn router(state: Arc<AppState>, max_upload_mb: usize) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/profiles", get(list_profiles))
        .route(
            "/profiles/{kind}/{name}",
            get(get_profile).put(put_profile).delete(delete_profile),
        )
        .route("/jobs", get(list_jobs).post(create_job))
        .route("/jobs/{id}", get(get_job).delete(delete_job))
        .route("/jobs/{id}/cancel", post(cancel_job))
        .route("/jobs/{id}/gcode", get(job_gcode))
        .route("/jobs/{id}/log", get(job_log))
        .route("/printers", get(list_printers).post(create_printer))
        .route(
            "/printers/{id}",
            axum::routing::put(update_printer).delete(delete_printer),
        )
        .route("/printers/{id}/status", get(printer_status))
        .route("/printers/{id}/send", post(send_to_printer))
        .route("/events", get(events))
        .layer(DefaultBodyLimit::max(max_upload_mb * 1024 * 1024))
        .layer(middleware::from_fn_with_state(state.clone(), require_token));
    Router::new().nest("/api", api).with_state(state)
}

/// Requires `Authorization: Bearer <token>` (or `?token=` for WebSockets and downloads)
/// when `EB_AUTH_TOKEN` is set.
async fn require_token(State(state): Shared, req: Request, next: Next) -> Response {
    let Some(expected) = state.auth_token.as_deref() else {
        return next.run(req).await;
    };
    let header_token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let query_token = req
        .uri()
        .query()
        .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token=")));
    let given = header_token.or(query_token).unwrap_or("");
    if constant_time_eq(given.as_bytes(), expected.as_bytes()) {
        next.run(req).await
    } else {
        ApiError(
            StatusCode::UNAUTHORIZED,
            "missing or wrong access token".into(),
        )
        .into_response()
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn health(State(state): Shared) -> Json<serde_json::Value> {
    let slicer = state.jobs.slicer();
    Json(json!({
        "name": "enderblender",
        "version": env!("CARGO_PKG_VERSION"),
        "slicer": { "backend": slicer.name(), "version": slicer.version().await },
        "model_extensions": MODEL_EXTENSIONS,
    }))
}

// ---- profiles ------------------------------------------------------------------------------

async fn list_profiles(State(state): Shared) -> ApiResult<impl IntoResponse> {
    Ok(Json(state.profiles.list().await?))
}

fn kind(s: &str) -> ApiResult<ProfileKind> {
    s.parse()
        .map_err(|e: anyhow::Error| ApiError::bad_request(e.to_string()))
}

async fn get_profile(
    State(state): Shared,
    Path((k, name)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    profiles::validate_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
    state
        .profiles
        .get(kind(&k)?, &name)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("profile"))
}

async fn put_profile(
    State(state): Shared,
    Path((k, name)): Path<(String, String)>,
    Json(settings): Json<Settings>,
) -> ApiResult<impl IntoResponse> {
    profiles::validate_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
    state
        .profiles
        .put(kind(&k)?, &name, &settings)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_profile(
    State(state): Shared,
    Path((k, name)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    profiles::validate_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
    match state.profiles.delete(kind(&k)?, &name).await? {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err(ApiError::not_found("profile")),
    }
}

// ---- jobs ----------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct SliceParams {
    #[serde(default)]
    name: Option<String>,
    printer: String,
    print: String,
    filament: String,
    #[serde(default)]
    overrides: Settings,
    /// Let the slicer centre/arrange the model; for files that were not placed on a plate.
    #[serde(default)]
    arrange: bool,
}

async fn list_jobs(State(state): Shared) -> Json<Vec<crate::jobs::Job>> {
    Json(state.jobs.list())
}

/// `multipart/form-data` with a `params` JSON part ([`SliceParams`]) followed by a `model`
/// file part (STL, 3MF, OBJ or STEP).
async fn create_job(
    State(state): Shared,
    mut multipart: Multipart,
) -> ApiResult<impl IntoResponse> {
    let (id, dir) = state.jobs.allocate().await?;
    let result = receive_job(&state, id, &dir, &mut multipart).await;
    if result.is_err() {
        state.jobs.discard(id).await;
    }
    result
}

async fn receive_job(
    state: &AppState,
    id: Uuid,
    dir: &std::path::Path,
    multipart: &mut Multipart,
) -> ApiResult<(StatusCode, Json<crate::jobs::Job>)> {
    let mut params: Option<SliceParams> = None;
    let mut model: Option<(PathBuf, String)> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?
    {
        match field.name() {
            Some("params") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?;
                params = Some(
                    serde_json::from_str(&text)
                        .map_err(|e| ApiError::bad_request(format!("params: {e}")))?,
                );
            }
            Some("model") => {
                let original = field.file_name().unwrap_or("model.stl").to_string();
                let ext = original
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !MODEL_EXTENSIONS.contains(&ext.as_str()) {
                    return Err(ApiError::bad_request(format!(
                        "unsupported model type `.{ext}`; use one of {}",
                        MODEL_EXTENSIONS.join(", ")
                    )));
                }
                let path = model_file_name(dir, &ext);
                let mut file = tokio::fs::File::create(&path)
                    .await
                    .map_err(anyhow::Error::from)?;
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?
                {
                    file.write_all(&chunk).await.map_err(anyhow::Error::from)?;
                }
                file.flush().await.map_err(anyhow::Error::from)?;
                let stem = original
                    .rsplit_once('.')
                    .map(|(s, _)| s)
                    .unwrap_or(&original)
                    .to_string();
                model = Some((path, stem));
            }
            _ => {}
        }
    }
    let params = params.ok_or_else(|| ApiError::bad_request("missing `params` part"))?;
    let (model, stem) = model.ok_or_else(|| ApiError::bad_request("missing `model` part"))?;

    let mut layers = Vec::new();
    for (k, name) in [
        (ProfileKind::Printer, &params.printer),
        (ProfileKind::Print, &params.print),
        (ProfileKind::Filament, &params.filament),
    ] {
        profiles::validate_name(name).map_err(|e| ApiError::bad_request(e.to_string()))?;
        let profile =
            state.profiles.get(k, name).await?.ok_or_else(|| {
                ApiError::bad_request(format!("{k} profile `{name}` does not exist"))
            })?;
        layers.push(profile.settings);
    }
    layers.push(params.overrides.clone());
    let settings = profiles::merge(&layers);

    let name = params.name.filter(|n| !n.trim().is_empty()).unwrap_or(stem);
    let job_profiles = JobProfiles {
        printer: params.printer,
        print: params.print,
        filament: params.filament,
        overrides: params.overrides,
        arrange: params.arrange,
    };
    let job = state.jobs.submit(id, name, model, job_profiles, settings);
    Ok((StatusCode::ACCEPTED, Json(job)))
}

fn job_id(s: &str) -> ApiResult<Uuid> {
    s.parse()
        .map_err(|_| ApiError::bad_request("invalid job id"))
}

async fn get_job(State(state): Shared, Path(id): Path<String>) -> ApiResult<impl IntoResponse> {
    state
        .jobs
        .get(job_id(&id)?)
        .map(Json)
        .ok_or_else(|| ApiError::not_found("job"))
}

async fn cancel_job(State(state): Shared, Path(id): Path<String>) -> ApiResult<impl IntoResponse> {
    match state.jobs.cancel(job_id(&id)?) {
        true => Ok(StatusCode::ACCEPTED),
        false => Err(ApiError(StatusCode::CONFLICT, "job is not running".into())),
    }
}

async fn delete_job(State(state): Shared, Path(id): Path<String>) -> ApiResult<impl IntoResponse> {
    match state
        .jobs
        .delete(job_id(&id)?)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e.to_string()))?
    {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err(ApiError::not_found("job")),
    }
}

/// File name used for downloads and printer uploads.
fn gcode_file_name(job_name: &str) -> String {
    let clean: String = job_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect();
    format!("{}.gcode", if clean.is_empty() { "print" } else { &clean })
}

async fn job_gcode(State(state): Shared, Path(id): Path<String>) -> ApiResult<Response> {
    let id = job_id(&id)?;
    let job = state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::not_found("job"))?;
    let path = state
        .jobs
        .gcode_path(id)
        .ok_or_else(|| ApiError(StatusCode::CONFLICT, "job has no G-code yet".into()))?;
    stream_file(path, "text/x.gcode", Some(&gcode_file_name(&job.name))).await
}

async fn job_log(State(state): Shared, Path(id): Path<String>) -> ApiResult<Response> {
    let id = job_id(&id)?;
    state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::not_found("job"))?;
    stream_file(
        state.jobs.file(id, "slicer.log"),
        "text/plain; charset=utf-8",
        None,
    )
    .await
}

async fn stream_file(
    path: PathBuf,
    content_type: &str,
    download_name: Option<&str>,
) -> ApiResult<Response> {
    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|_| ApiError::not_found("file"))?;
    let len = file.metadata().await.map_err(anyhow::Error::from)?.len();
    let mut resp = Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, len);
    if let Some(name) = download_name {
        resp = resp.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\""),
        );
    }
    Ok(resp
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(file)))
        .map_err(anyhow::Error::from)?)
}

// ---- printers ------------------------------------------------------------------------------

async fn list_printers(State(state): Shared) -> impl IntoResponse {
    Json(state.printers.list().await)
}

async fn create_printer(
    State(state): Shared,
    Json(input): Json<PrinterInput>,
) -> ApiResult<impl IntoResponse> {
    let view = state
        .printers
        .create(input)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn update_printer(
    State(state): Shared,
    Path(id): Path<String>,
    Json(input): Json<PrinterInput>,
) -> ApiResult<impl IntoResponse> {
    let id = id
        .parse()
        .map_err(|_| ApiError::bad_request("invalid printer id"))?;
    state
        .printers
        .update(id, input)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("printer"))
}

async fn delete_printer(
    State(state): Shared,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let id = id
        .parse()
        .map_err(|_| ApiError::bad_request("invalid printer id"))?;
    match state.printers.delete(id).await? {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err(ApiError::not_found("printer")),
    }
}

async fn printer_status(
    State(state): Shared,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let id = id
        .parse()
        .map_err(|_| ApiError::bad_request("invalid printer id"))?;
    let printer = state
        .printers
        .get(id)
        .await
        .ok_or_else(|| ApiError::not_found("printer"))?;
    Ok(Json(state.printers.status(&printer).await))
}

#[derive(Deserialize)]
struct SendParams {
    job_id: Uuid,
    #[serde(default)]
    start: bool,
}

async fn send_to_printer(
    State(state): Shared,
    Path(id): Path<String>,
    Json(params): Json<SendParams>,
) -> ApiResult<impl IntoResponse> {
    let id = id
        .parse()
        .map_err(|_| ApiError::bad_request("invalid printer id"))?;
    let printer = state
        .printers
        .get(id)
        .await
        .ok_or_else(|| ApiError::not_found("printer"))?;
    let job = state
        .jobs
        .get(params.job_id)
        .ok_or_else(|| ApiError::not_found("job"))?;
    let gcode = state
        .jobs
        .gcode_path(params.job_id)
        .ok_or_else(|| ApiError(StatusCode::CONFLICT, "job has no G-code yet".into()))?;
    let file_name = gcode_file_name(&job.name);
    state
        .printers
        .upload(&printer, gcode, &file_name, params.start)
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    Ok(Json(json!({ "file": file_name, "started": params.start })))
}

// ---- events --------------------------------------------------------------------------------

/// Pushes `{"type":"snapshot","jobs":[...]}` on connect, then `{"type":"job","job":{...}}` on
/// every job change.
async fn events(State(state): Shared, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| pump_events(state, socket))
}

async fn pump_events(state: Arc<AppState>, mut socket: WebSocket) {
    use tokio::sync::broadcast::error::RecvError;
    let mut rx = state.jobs.subscribe();
    let snapshot =
        |state: &AppState| json!({ "type": "snapshot", "jobs": state.jobs.list() }).to_string();
    if socket
        .send(Message::Text(snapshot(&state).into()))
        .await
        .is_err()
    {
        return;
    }
    loop {
        tokio::select! {
            event = rx.recv() => {
                let text = match event {
                    Ok(job) => json!({ "type": "job", "job": job }).to_string(),
                    Err(RecvError::Lagged(_)) => snapshot(&state),
                    Err(RecvError::Closed) => break,
                };
                if socket.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            msg = socket.recv() => match msg {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            }
        }
    }
}
