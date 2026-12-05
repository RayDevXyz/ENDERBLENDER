//! End-to-end API tests. The slicing test needs a `prusa-slicer` binary on PATH (or
//! `EB_SLICER_BIN`) and is skipped when none is found.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{api, build_state, config::Config};

fn test_config(dir: &std::path::Path, token: Option<&str>) -> Config {
    Config {
        bind: "127.0.0.1:0".parse().unwrap(),
        data_dir: dir.to_path_buf(),
        web_dir: None,
        slicer_bin: std::env::var("EB_SLICER_BIN")
            .unwrap_or_else(|_| "prusa-slicer".into())
            .into(),
        workers: 2,
        max_upload_mb: 64,
        auth_token: token.map(str::to_string),
    }
}

async fn app(dir: &std::path::Path, token: Option<&str>) -> Router {
    let config = test_config(dir, token);
    api::router(build_state(&config).await.unwrap(), config.max_upload_mb)
}

async fn call(app: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn get(uri: &str) -> Request<Body> {
    Request::get(uri).body(Body::empty()).unwrap()
}

fn json_req(method: &str, uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// A 20 mm cube as ASCII STL, offset to (x, y) on the bed.
fn cube_stl(x: f32, y: f32) -> String {
    let v = |i: usize| {
        let (a, b, c) = [
            (0, 0, 0),
            (1, 0, 0),
            (1, 1, 0),
            (0, 1, 0),
            (0, 0, 1),
            (1, 0, 1),
            (1, 1, 1),
            (0, 1, 1),
        ][i];
        (x + 20.0 * a as f32, y + 20.0 * b as f32, 20.0 * c as f32)
    };
    let faces = [
        [0, 2, 1],
        [0, 3, 2],
        [4, 5, 6],
        [4, 6, 7],
        [0, 1, 5],
        [0, 5, 4],
        [1, 2, 6],
        [1, 6, 5],
        [2, 3, 7],
        [2, 7, 6],
        [3, 0, 4],
        [3, 4, 7],
    ];
    let mut s = String::from("solid cube\n");
    for f in faces {
        s.push_str("facet normal 0 0 0\nouter loop\n");
        for i in f {
            let (a, b, c) = v(i);
            s.push_str(&format!("vertex {a} {b} {c}\n"));
        }
        s.push_str("endloop\nendfacet\n");
    }
    s + "endsolid cube\n"
}

fn multipart_job(params: Value, file_name: &str, model: &str) -> Request<Body> {
    let boundary = "ebtestboundary";
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"params\"\r\n\r\n{params}\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"model\"; filename=\"{file_name}\"\r\n\
         Content-Type: application/octet-stream\r\n\r\n{model}\r\n--{boundary}--\r\n"
    );
    Request::post("/api/jobs")
        .header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(Body::from(body))
        .unwrap()
}

fn slicer_available() -> bool {
    let bin = std::env::var("EB_SLICER_BIN").unwrap_or_else(|_| "prusa-slicer".into());
    std::process::Command::new(bin)
        .arg("--help")
        .output()
        .is_ok()
}

fn std_params() -> Value {
    json!({
        "name": "cube",
        "printer": "Generic 220x220 (Marlin)",
        "print": "0.20mm Standard",
        "filament": "Generic PLA",
        "overrides": { "fill_density": "40%" }
    })
}

#[tokio::test]
async fn seeds_and_edits_profiles() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path(), None).await;

    let (status, list) = call(&app, get("/api/profiles")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        list.as_array()
            .unwrap()
            .iter()
            .any(|p| p["kind"] == "printer")
    );

    let (status, _) = call(
        &app,
        json_req(
            "PUT",
            "/api/profiles/print/My%20Draft",
            json!({"layer_height": "0.3"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, profile) = call(&app, get("/api/profiles/print/My%20Draft")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profile["settings"]["layer_height"], "0.3");

    let (status, _) = call(&app, get("/api/profiles/print/..%2F..%2Fescape")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = call(&app, get("/api/profiles/gizmo/x")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn rejects_unknown_profiles_and_model_types() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path(), None).await;
    let mut params = std_params();
    params["printer"] = json!("Nope");
    let (status, body) = call(&app, multipart_job(params, "cube.stl", &cube_stl(0.0, 0.0))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, _) = call(&app, multipart_job(std_params(), "cube.exe", "x")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Rejected uploads leave no job directories behind.
    assert_eq!(
        std::fs::read_dir(dir.path().join("jobs")).unwrap().count(),
        0
    );
}

#[tokio::test]
async fn token_is_enforced_when_configured() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path(), Some("s3cret")).await;
    assert_eq!(
        call(&app, get("/api/profiles")).await.0,
        StatusCode::UNAUTHORIZED
    );
    let authed = Request::get("/api/profiles")
        .header(header::AUTHORIZATION, "Bearer s3cret")
        .body(Body::empty())
        .unwrap();
    assert_eq!(call(&app, authed).await.0, StatusCode::OK);
    assert_eq!(
        call(&app, get("/api/profiles?token=s3cret")).await.0,
        StatusCode::OK
    );
}

async fn wait_for_job(app: &Router, id: &str) -> Value {
    for _ in 0..600 {
        let (_, job) = call(app, get(&format!("/api/jobs/{id}"))).await;
        if ["done", "failed", "cancelled"].contains(&job["state"].as_str().unwrap_or("")) {
            return job;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("job {id} did not finish");
}

/// A minimal Moonraker stand-in recording uploads.
async fn mock_moonraker() -> (String, Arc<Mutex<Vec<(String, String, usize)>>>) {
    use axum::{
        Json,
        extract::Multipart,
        routing::{get, post},
    };
    let uploads: Arc<Mutex<Vec<(String, String, usize)>>> = Default::default();
    let seen = uploads.clone();
    let app = Router::new()
        .route(
            "/server/files/upload",
            post(move |mut mp: Multipart| {
                let seen = seen.clone();
                async move {
                    let (mut name, mut print, mut len) = (String::new(), String::new(), 0);
                    while let Some(field) = mp.next_field().await.unwrap() {
                        match field.name().unwrap_or("") {
                            "print" => print = field.text().await.unwrap(),
                            "file" => {
                                name = field.file_name().unwrap_or("").to_string();
                                len = field.bytes().await.unwrap().len();
                            }
                            _ => {}
                        }
                    }
                    seen.lock().unwrap().push((name, print, len));
                    Json(json!({"result": "ok"}))
                }
            }),
        )
        .route(
            "/printer/objects/query",
            get(|| async {
                Json(json!({"result": {"status": {
                    "print_stats": {"state": "standby", "filename": ""},
                    "virtual_sdcard": {"progress": 0.0},
                    "extruder": {"temperature": 24.5, "target": 0.0},
                    "heater_bed": {"temperature": 23.0, "target": 0.0}
                }}}))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), uploads)
}

#[tokio::test]
async fn slices_and_sends_to_moonraker() {
    if !slicer_available() {
        eprintln!("skipping: no prusa-slicer binary");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path(), None).await;

    let (status, job) = call(
        &app,
        multipart_job(std_params(), "cube.stl", &cube_stl(150.0, 140.0)),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{job}");
    let id = job["id"].as_str().unwrap().to_string();
    let job = wait_for_job(&app, &id).await;
    assert_eq!(job["state"], "done", "{job}");
    assert!(job["stats"]["layers"].as_u64().unwrap() >= 90);
    assert!(job["stats"]["estimated_seconds"].as_u64().unwrap() > 0);

    let resp = app
        .clone()
        .oneshot(get(&format!("/api/jobs/{id}/gcode")))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let gcode = String::from_utf8(
        to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    // Overrides apply, and --dont-arrange keeps the cube where the plate put it.
    assert!(gcode.contains("; fill_density = 40%"));
    assert!(
        gcode
            .lines()
            .any(|l| l.starts_with("G1 X15") || l.starts_with("G1 X16"))
    );

    let (moonraker, uploads) = mock_moonraker().await;
    let (status, printer) = call(
        &app,
        json_req(
            "POST",
            "/api/printers",
            json!({"name": "Voron", "kind": "moonraker", "url": moonraker, "api_key": "k"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(printer["has_api_key"], true);
    assert!(printer.get("api_key").is_none());
    let pid = printer["id"].as_str().unwrap();

    let (status, st) = call(&app, get(&format!("/api/printers/{pid}/status"))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(st["online"], true);
    assert_eq!(st["state"], "standby");

    let (status, sent) = call(
        &app,
        json_req(
            "POST",
            &format!("/api/printers/{pid}/send"),
            json!({"job_id": id, "start": true}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{sent}");
    let uploads = uploads.lock().unwrap().clone();
    assert_eq!(
        uploads,
        vec![("cube.gcode".to_string(), "true".to_string(), gcode.len())]
    );

    // Finished jobs survive a restart.
    drop(app);
    let app = self::app(dir.path(), None).await;
    let (_, job) = call(&app, get(&format!("/api/jobs/{id}"))).await;
    assert_eq!(job["state"], "done");
}

#[tokio::test]
async fn reports_slicer_failures() {
    if !slicer_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path(), None).await;
    // Off the 220 mm bed: PrusaSlicer refuses to export.
    let (_, job) = call(
        &app,
        multipart_job(std_params(), "far.stl", &cube_stl(500.0, 500.0)),
    )
    .await;
    let job = wait_for_job(&app, job["id"].as_str().unwrap()).await;
    assert_eq!(job["state"], "failed", "{job}");
    assert!(job["error"].as_str().unwrap().contains("outside the bed"));

    // The same model sliced with `arrange` is placed on the bed by the slicer.
    let mut params = std_params();
    params["arrange"] = json!(true);
    let (_, job) = call(
        &app,
        multipart_job(params, "far.stl", &cube_stl(500.0, 500.0)),
    )
    .await;
    let job = wait_for_job(&app, job["id"].as_str().unwrap()).await;
    assert_eq!(job["state"], "done", "{job}");
}

#[tokio::test]
async fn serves_precompressed_cached_assets() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("index.html"), "<html></html>").unwrap();
    std::fs::write(dir.path().join("assets/kernel.wasm"), vec![0u8; 4096]).unwrap();
    std::fs::write(dir.path().join("assets/kernel.wasm.gz"), b"gzipped").unwrap();
    let app = crate::static_files(dir.path());

    let req = Request::get("/assets/kernel.wasm")
        .header(header::ACCEPT_ENCODING, "gzip")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()[header::CONTENT_ENCODING], "gzip");
    assert_eq!(resp.headers()[header::CONTENT_TYPE], "application/wasm");
    assert!(
        resp.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("immutable")
    );

    // Without gzip support the original file is sent; unknown paths fall back to the app.
    let resp = app
        .clone()
        .oneshot(get("/assets/kernel.wasm"))
        .await
        .unwrap();
    assert_eq!(
        to_bytes(resp.into_body(), usize::MAX).await.unwrap().len(),
        4096
    );
    let resp = app
        .clone()
        .oneshot(get("/some/client/route"))
        .await
        .unwrap();
    assert_eq!(
        to_bytes(resp.into_body(), usize::MAX).await.unwrap(),
        "<html></html>"
    );
}
