//! M6 多 Mac：hub（`vitalsd --hub`）+ agent（`vitalsd --agent <url>`）。
//! 协议（IMPLEMENTATION_PUZZLE P10）：agent 每秒 POST /api/v1/hub/push（Bearer token），
//! body = Snapshot JSON；hub 存 hub_samples(host_id, ts, data)，前端 host 下拉 = 模板变量。

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;

use crate::collectors::CollectorSet;
use crate::config::Config;
use crate::store::Db;
use crate::types::Snapshot;

#[derive(Clone)]
struct HubState {
    db: Arc<Db>,
    token: String,
}

pub async fn serve_hub(port: u16) -> anyhow::Result<()> {
    let config = Config::load();
    let db_path = crate::app_support_dir()?.join("vitals-hub.db");
    let db = Arc::new(Db::open(&db_path)?);
    let token = config.token.clone();
    let state = HubState { db, token };

    let app = Router::new()
        .route("/api/v1/hub/push", post(hub_push))
        .route("/api/v1/hub/hosts", get(hub_hosts))
        .route("/api/v1/hub/snapshot", get(hub_snapshot))
        .route("/api/v1/hub/history", get(hub_history))
        .layer(axum::middleware::from_fn_with_state(state.clone(), hub_require_auth))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{}", port)).await?;
    tracing::info!("vitalsd hub listening on 0.0.0.0:{}", port);
    axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await?;
    Ok(())
}

/// hub 全端点鉴权（以前只有 push 校验，hosts/snapshot/history 三个读端点对 LAN 裸奔）。
/// loopback 豁免（本机 serve 的 /api/v1/hub/* 代理、本机调试）；远程需 Authorization: Bearer。
async fn hub_require_auth(
    State(state): State<HubState>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    // push 始终校验 token（含 loopback，保持原行为），由 handler 自查
    let is_push = req.uri().path() == "/api/v1/hub/push";
    if is_push || addr.ip().is_loopback() || auth_ok(&state, req.headers()) {
        next.run(req).await
    } else {
        (StatusCode::UNAUTHORIZED, "token required").into_response()
    }
}

fn auth_ok(state: &HubState, headers: &HeaderMap) -> bool {
    if state.token.is_empty() {
        return true;
    }
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if auth == format!("Bearer {}", state.token) {
            return true;
        }
    }
    false
}

#[derive(Deserialize)]
struct PushQuery {
    host: Option<String>,
}

async fn hub_push(
    State(state): State<HubState>,
    headers: HeaderMap,
    Query(q): Query<PushQuery>,
    Json(snap): Json<Snapshot>,
) -> Response {
    if !auth_ok(&state, &headers) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let host = q.host.unwrap_or_else(|| snap.device.model.clone());
    let host = if host.is_empty() { "unknown".into() } else { host };
    let ts = snap.ts_ms / 1000;
    let data = serde_json::to_vec(&snap).unwrap_or_default();
    let device_json = serde_json::to_string(&snap.device).unwrap_or_default();
    if let Err(e) = state.db.hub_upsert_host(&host, &host, &device_json) {
        return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
    }
    if let Err(e) = state.db.hub_insert_sample(&host, ts, &data) {
        return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
    }
    Json(serde_json::json!({ "ok": true, "host": host })).into_response()
}

async fn hub_hosts(State(state): State<HubState>) -> Response {
    match state.db.hub_list_hosts() {
        Ok(hosts) => {
            let list: Vec<serde_json::Value> = hosts
                .iter()
                .map(|(id, name, last_seen, device)| {
                    serde_json::json!({ "host_id": id, "name": name, "last_seen": last_seen, "device": serde_json::from_str::<serde_json::Value>(device).unwrap_or_default() })
                })
                .collect();
            Json(serde_json::json!({ "hosts": list })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
struct SnapQuery {
    host: String,
}

async fn hub_snapshot(State(state): State<HubState>, Query(q): Query<SnapQuery>) -> Response {
    match state.db.hub_latest(&q.host) {
        Ok(Some((ts, data))) => {
            let mut v: serde_json::Value = serde_json::from_str(&data).unwrap_or_default();
            if let Some(obj) = v.as_object_mut() {
                obj.insert("hub_ts".into(), serde_json::json!(ts));
            }
            Json(v).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "no data").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
struct HubHistoryQuery {
    host: String,
    from: i64,
    to: i64,
    #[serde(default)]
    step: Option<i64>,
}

async fn hub_history(State(state): State<HubState>, Query(q): Query<HubHistoryQuery>) -> Response {
    let step = q.step.unwrap_or_else(|| {
        let range = (q.to - q.from).max(1);
        (range / 600).max(1)
    });
    match state.db.hub_range(&q.host, q.from, q.to, step) {
        Ok(rows) => {
            // 每行是完整 Snapshot JSON；提取常用序列
            let mut series: std::collections::BTreeMap<String, Vec<(i64, f64)>> = Default::default();
            for (ts, data) in &rows {
                let v: serde_json::Value = serde_json::from_str(data).unwrap_or_default();
                let g = |path: &[&str]| -> Option<f64> {
                    let mut cur = &v;
                    for p in path {
                        cur = cur.get(*p)?;
                    }
                    cur.as_f64()
                };
                let put = |m: &mut std::collections::BTreeMap<String, Vec<(i64, f64)>>, name: &str, val: f64| {
                    m.entry(name.into()).or_default().push((*ts, val));
                };
                if let Some(x) = g(&["cpu", "util"]) {
                    put(&mut series, "cpu.util", x);
                }
                if let Some(x) = g(&["cpu", "temp_c"]) {
                    put(&mut series, "cpu.temp_c", x);
                }
                if let Some(x) = g(&["cpu", "package_w"]) {
                    put(&mut series, "cpu.package_w", x);
                }
                if let Some(x) = g(&["gpu", "power_w"]) {
                    put(&mut series, "gpu.power_w", x);
                }
                if let Some(x) = g(&["mem", "used_gb"]) {
                    put(&mut series, "mem.used_gb", x);
                }
                if let Some(x) = g(&["disk", "read_mbs"]) {
                    put(&mut series, "disk.read_mbs", x);
                }
                if let Some(x) = g(&["disk", "write_mbs"]) {
                    put(&mut series, "disk.write_mbs", x);
                }
            }
            Json(serde_json::json!({ "step_s": step, "series": series })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// agent 模式：采集 → POST hub。阻塞循环。
pub async fn run_agent(url: String, token: Option<String>, host_id: Option<String>, _port: u16) -> anyhow::Result<()> {
    let config = Config::load();
    let token = token.unwrap_or(config.token.clone());
    let host = host_id.unwrap_or_else(|| {
        crate::collectors::device::device_info().model
    });
    let client = ureq_like_client();
    let mut cols = CollectorSet::new();
    let power_mgr = crate::collectors::PowerManager::new();
    let power = power_mgr.spawn();
    let device = cols.device.clone();

    let push_url = format!("{}/api/v1/hub/push?host={}", url.trim_end_matches('/'), host);
    tracing::info!("agent pushing to {} as {}", push_url, host);

    let mut last = std::time::Instant::now();
    loop {
        let dt = last.elapsed().as_secs_f64();
        last = std::time::Instant::now();
        let parts = cols.sample(dt.max(0.001), &power);
        let now_ms = chrono::Utc::now().timestamp_millis();
        let iso = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(now_ms)
            .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
            .unwrap_or_default();
        let snap = Snapshot {
            ts: iso,
            ts_ms: now_ms,
            device: device.clone(),
            cpu: parts.cpu,
            gpu: parts.gpu,
            ane: parts.ane,
            mem: parts.mem,
            disk: parts.disk,
            net: parts.net,
            battery: parts.battery,
            fans: parts.fans,
            temps: parts.temps,
            selfmon: parts.selfmon,
            collectors: parts.collectors,
            thermal: parts.thermal,
            ssds: parts.ssds,
            processes: parts.processes,
            wifi: parts.wifi,
            tcp_established: parts.tcp,
            history: None,
        };
        let body = serde_json::to_string(&snap)?;
        match client.post_json(&push_url, &token, &body) {
            Ok(code) if (200..300).contains(&code) => {}
            Ok(code) => tracing::warn!("hub push failed: HTTP {}", code),
            Err(e) => tracing::warn!("hub push error: {}", e),
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// 极简 HTTP POST（避免引 reqwest 的重量级依赖树；agent 模式够用）
struct TinyClient;

impl TinyClient {
    fn post_json(&self, url: &str, token: &str, body: &str) -> anyhow::Result<u16> {
        let parsed = url::parse(url)?;
        let addr = format!("{}:{}", parsed.host, parsed.port);
        let mut stream = std::net::TcpStream::connect(&addr)?;
        use std::io::{Read, Write};
        let req = format!(
            "POST {} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            parsed.path, parsed.host, token, body.len(), body
        );
        stream.write_all(req.as_bytes())?;
        stream.flush()?;
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf)?;
        let resp = String::from_utf8_lossy(&buf);
        let status = resp
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        Ok(status)
    }
}

fn ureq_like_client() -> TinyClient {
    TinyClient
}

mod url {
    pub struct Parsed {
        pub host: String,
        pub port: u16,
        pub path: String,
    }
    pub fn parse(u: &str) -> anyhow::Result<Parsed> {
        let u = u.strip_prefix("http://").unwrap_or(u);
        let (hostport, path) = u.split_once('/').unwrap_or((u, ""));
        let (host, port) = hostport.split_once(':').unwrap_or((hostport, "80"));
        Ok(Parsed {
            host: host.to_string(),
            port: port.parse()?,
            path: format!("/{}", path),
        })
    }
}