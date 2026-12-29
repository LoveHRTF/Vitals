//! 路由：/api/v1/* + WS /api/v1/stream + /metrics + SPA。
//! 鉴权：loopback 豁免；远程需 token（?token= / Authorization: Bearer / X-Vitals-Token）。

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use tokio::sync::broadcast;

use crate::api::{assets, build_spa_response, AppState};
use crate::config::Config;
use crate::types::Annotation;

pub fn router(state: Arc<AppState>) -> Router {
    let api = Router::new()
        .route("/api/v1/snapshot", get(snapshot))
        .route("/api/v1/device", get(device))
        .route("/api/v1/history", get(history))
        .route("/api/v1/export", get(export))
        .route("/api/v1/annotations", get(list_annotations).post(add_annotation))
        .route("/api/v1/config", get(get_config).post(post_config))
        .route("/api/v1/collectors", get(collectors))
        .route("/api/v1/stream", get(ws_stream))
        .route("/api/v1/hub/{*path}", get(hub_proxy))
        .route("/api/v1/power/sudo", post(power_sudo))
        .route("/api/v1/helper/install", post(helper_install))
        .route("/api/v1/helper/status", get(helper_status))
        .route("/api/v1/client-log", post(client_log))
        .route("/metrics", get(metrics))
        .layer(axum::middleware::from_fn_with_state(state.clone(), require_auth))
        .with_state(state.clone());

    Router::new()
        .merge(api)
        .fallback(spa)
        .with_state(state)
}

// ---- token 鉴权 ----

/// 统一鉴权中间件：/api/v1/* 与 /metrics 全部走这里（SPA 静态资源不走）。
/// loopback 豁免；远程需 token（?token= / Authorization: Bearer / X-Vitals-Token）。
/// 以前各 handler 自查，漏了 GET /config（响应含 token）、/device、/collectors、/metrics，
/// 且 /history、POST /config 不认 ?token=。handler 内的自查保留作纵深防御。
/// 例外：POST /api/v1/annotations 允许 token 放在 JSON body 里，中间件读不到 body，交给 handler 自查。
async fn require_auth(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if addr.ip().is_loopback() {
        return next.run(req).await;
    }
    if req.method() == axum::http::Method::POST && req.uri().path() == "/api/v1/annotations" {
        return next.run(req).await;
    }
    let query_token = query_param(req.uri().query().unwrap_or(""), "token");
    if token_ok(&state, req.headers(), query_token.as_deref()) {
        next.run(req).await
    } else {
        (StatusCode::UNAUTHORIZED, "token required").into_response()
    }
}

/// 从原始 query string 取一个参数（含 %XX 解码；token 是 hex，解码只为稳妥）
fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == key {
            let b = v.as_bytes();
            let mut out = Vec::with_capacity(b.len());
            let mut i = 0;
            while i < b.len() {
                if b[i] == b'%' && i + 2 < b.len() {
                    let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok();
                    if let Some(x) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                        out.push(x);
                        i += 3;
                        continue;
                    }
                }
                out.push(b[i]);
                i += 1;
            }
            return String::from_utf8(out).ok();
        }
    }
    None
}

fn token_ok(state: &AppState, headers: &HeaderMap, query_token: Option<&str>) -> bool {
    // loopback 由调用方判断；这里只验 token
    let cfg = state.config.read().unwrap();
    if cfg.token.is_empty() {
        return true;
    }
    if let Some(qt) = query_token {
        if qt == cfg.token {
            return true;
        }
    }
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(t) = auth.strip_prefix("Bearer ") {
            if t == cfg.token {
                return true;
            }
        }
    }
    if let Some(t) = headers.get("x-vitals-token").and_then(|v| v.to_str().ok()) {
        if t == cfg.token {
            return true;
        }
    }
    false
}

// ---- handlers ----

async fn snapshot(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let mut snap = state.snapshot();
    // 固定序列 + 当前每块盘的读/写（按盘名；前端在 WS 帧停更时靠这份数据画逐盘图）
    let disk_names: Vec<String> = snap
        .disk
        .devices
        .iter()
        .flat_map(|d| [format!("disk.{}.read_mbs", d.name), format!("disk.{}.write_mbs", d.name)])
        .collect();
    let mut names: Vec<&str> = crate::store::DEFAULT_SERIES.to_vec();
    names.extend(disk_names.iter().map(|s| s.as_str()));
    snap.history = Some(crate::types::HistoryBlock {
        window_s: 300,
        step_s: 1,
        series: state.ring.series(300, &names),
    });
    Json(snap).into_response()
}

async fn device(State(state): State<Arc<AppState>>) -> Json<crate::types::DeviceInfo> {
    Json(state.device.clone())
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

#[derive(Deserialize)]
struct HistoryQuery {
    series: String,
    from: i64,
    to: i64,
    #[serde(default)]
    step: Option<String>, // "auto" 或数字
}

async fn history(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HistoryQuery>,
) -> Response {
    // 鉴权由 require_auth 中间件统一做（这里旧的自查不认 ?token=，已移除）
    let _ = (&addr, &headers);
    let series: Vec<String> = q.series.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if series.is_empty() {
        return (StatusCode::BAD_REQUEST, "series required").into_response();
    }
    let step = q.step.as_deref().and_then(|s| {
        if s == "auto" {
            None
        } else {
            s.parse::<u32>().ok()
        }
    });
    match state.db.query_history(&series, q.from, q.to, step) {
        Ok((step_s, data)) => Json(serde_json::json!({ "step_s": step_s, "series": data })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// 导出（R2.3 Feature #4）：?series=a,b&from&to&format=csv|json&filename=
#[derive(Deserialize)]
struct ExportQuery {
    series: String,
    from: i64,
    to: i64,
    #[serde(default)]
    format: Option<String>, // csv（默认）| json
    #[serde(default)]
    step: Option<String>,
    #[serde(default)]
    filename: Option<String>,
    token: Option<String>,
}

async fn export(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<ExportQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let series: Vec<String> = q.series.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if series.is_empty() {
        return (StatusCode::BAD_REQUEST, "series required").into_response();
    }
    let step = q.step.as_deref().and_then(|s| if s == "auto" { None } else { s.parse::<u32>().ok() });
    let (step_s, data) = match state.db.query_history(&series, q.from, q.to, step) {
        Ok(v) => v,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let fmt = q.format.as_deref().unwrap_or("csv");
    let filename = q.filename.unwrap_or_else(|| format!("vitals-export.{}", fmt));
    let (ctype, body): (&str, String) = if fmt == "json" {
        ("application/json", serde_json::to_string_pretty(&serde_json::json!({ "step_s": step_s, "series": data })).unwrap_or_default())
    } else {
        // CSV：ts 列 + 每序列一列（按序列名排序，时间轴取并集首序列）
        let mut names: Vec<&String> = data.keys().collect();
        names.sort();
        let mut csv = String::from("ts");
        for n in &names {
            csv.push(',');
            csv.push_str(n);
        }
        csv.push('\n');
        // 以最长序列为时间轴
        let longest = names.iter().map(|n| data.get(*n).map_or(0, |v| v.len())).max().unwrap_or(0);
        for i in 0..longest {
            csv.push_str(&format!("{}", q.from + (i as i64) * step_s as i64));
            for n in &names {
                csv.push(',');
                if let Some(v) = data.get(*n).and_then(|v| v.get(i)) {
                    if v.1.is_finite() {
                        csv.push_str(&format!("{}", v.1));
                    }
                }
            }
            csv.push('\n');
        }
        ("text/csv", csv)
    };
    let mut res = Response::new(axum::body::Body::from(body));
    res.headers_mut().insert(axum::http::header::CONTENT_TYPE, ctype.parse().unwrap());
    res.headers_mut().insert(
        axum::http::header::CONTENT_DISPOSITION,
        format!("attachment; filename=\"{}\"", filename).parse().unwrap(),
    );
    res.into_response()
}

async fn list_annotations(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<RangeQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let now = chrono::Utc::now().timestamp();
    let from = q.from.unwrap_or(now - 7 * 86400);
    let to = q.to.unwrap_or(now);
    match state.db.list_annotations(from, to) {
        Ok(list) => Json(list).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
struct RangeQuery {
    from: Option<i64>,
    to: Option<i64>,
    token: Option<String>,
}

#[derive(Deserialize)]
struct AnnotationIn {
    ts: i64,
    text: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    region_from: Option<i64>,
    #[serde(default)]
    region_to: Option<i64>,
    token: Option<String>,
}

async fn add_annotation(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<AnnotationIn>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, body.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    match state.db.add_annotation(body.ts, &body.text, &body.tags, body.region_from, body.region_to, "manual") {
        Ok(id) => Json(Annotation { id, ts: body.ts, text: body.text, tags: body.tags, region_from: body.region_from, region_to: body.region_to, kind: "manual".into() }).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
struct ConfigPatch {
    port: Option<u16>,
    lan_enabled: Option<bool>,
    powermetrics_enabled: Option<bool>,
    token: Option<String>,
    autostart: Option<bool>,
    hidden_cards: Option<Vec<String>>,
    card_order: Option<Vec<String>>,
    card_sizes: Option<std::collections::HashMap<String, u8>>,
    custom_series: Option<Vec<String>>,
    toolbar_time_controls: Option<bool>,
    tray_readout: Option<bool>,
    log_retention_days: Option<u32>,
    cpu_display_mode: Option<String>,
}

/// config 富化响应（get/post 共用）：About 页 "服务与访问" 卡数据（DESIGN §5）
fn config_response(state: &Arc<AppState>) -> axum::response::Response {
    let cfg = state.config.read().unwrap().clone();
    let lan_ip = local_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
    let lan = state.lan_effective();
    let lan_url = if lan {
        format!("http://{}:{}", lan_ip, cfg.port)
    } else {
        format!("http://127.0.0.1:{}", cfg.port)
    };
    let body = serde_json::json!({
        "port": cfg.port,
        "lan_enabled": lan,
        "lan_persisted": cfg.lan_enabled,
        "token": cfg.token,
        "powermetrics_enabled": cfg.powermetrics_enabled,
        "autostart": crate::service::is_installed(),
        "lan_url": lan_url,
        "mdns_name": if lan { "vitals.local" } else { "" },
        "running": true,
        "started_ms": state.started_ms,
        "build": crate::BUILD_ID,
        "hidden_cards": cfg.hidden_cards,
        "card_order": cfg.card_order,
        "card_sizes": cfg.card_sizes,
        "custom_series": cfg.custom_series,
        "toolbar_time_controls": cfg.toolbar_time_controls,
        "tray_readout": cfg.tray_readout,
        "log_retention_days": cfg.log_retention_days,
        "cpu_display_mode": cfg.cpu_display_mode,
    });
    axum::Json(body).into_response()
}

async fn get_config(State(state): State<Arc<AppState>>) -> axum::response::Response {
    config_response(&state)
}

fn local_lan_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) => Some(v4.to_string()),
        _ => None,
    }
}

async fn post_config(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(patch): Json<ConfigPatch>,
) -> Response {
    // 鉴权由 require_auth 中间件统一做（这里旧的自查不认 ?token=，已移除）
    let _ = (&addr, &headers);
    {
        let mut cfg = state.config.write().unwrap();
        if let Some(p) = patch.port {
            cfg.port = p;
        }
        if let Some(l) = patch.lan_enabled {
            cfg.lan_enabled = l;
        }
        if let Some(pm) = patch.powermetrics_enabled {
            cfg.powermetrics_enabled = pm;
        }
        if let Some(tk) = patch.token {
            if !tk.is_empty() {
                cfg.token = tk;
            }
        }
        if let Some(hc) = patch.hidden_cards {
            cfg.hidden_cards = hc;
        }
        if let Some(co) = patch.card_order {
            cfg.card_order = co;
        }
        if let Some(cs) = patch.card_sizes {
            cfg.card_sizes = cs;
        }
        if let Some(rd) = patch.log_retention_days {
            cfg.log_retention_days = rd.max(1);
        }
        if let Some(m) = patch.cpu_display_mode {
            if ["total", "type", "core", "core-type", "core-all"].contains(&m.as_str()) {
                cfg.cpu_display_mode = m;
            }
        }
        if let Some(cs) = patch.custom_series {
            cfg.custom_series = cs;
        }
        if let Some(tt) = patch.toolbar_time_controls {
            cfg.toolbar_time_controls = tt;
        }
        if let Some(tr) = patch.tray_readout {
            cfg.tray_readout = tr;
        }
        if let Err(e) = cfg.save() {
            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
        }
    }
    // LaunchAgent 开关（DESIGN §5 开机自启）
    if let Some(on) = patch.autostart {
        let lan = state.lan_effective();
        let r = if on { crate::service::install(lan) } else { crate::service::uninstall() };
        if let Err(e) = r {
            return (StatusCode::INTERNAL_SERVER_ERROR, format!("autostart: {}", e)).into_response();
        }
    }
    config_response(&state)
}

async fn collectors(State(state): State<Arc<AppState>>) -> Json<Vec<crate::types::CollectorDiag>> {
    Json(state.snapshot().collectors)
}

// ---- WS ----

async fn ws_stream(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    ws.on_upgrade(move |socket| handle_ws(socket, state))
}

async fn handle_ws(mut socket: axum::extract::ws::WebSocket, state: Arc<AppState>) {
    use axum::extract::ws::Message;
    use futures::{SinkExt, StreamExt};
    let mut rx = state.tx.subscribe();
    // 首帧：当前快照
    if let Ok(f) = rx.recv().await {
        if socket.send(Message::Text(serde_json::to_string(&f).unwrap_or_default().into())).await.is_err() {
            return;
        }
    }
    loop {
        tokio::select! {
            r = rx.recv() => {
                match r {
                    Ok(f) => {
                        let txt = serde_json::to_string(&f).unwrap_or_default();
                        if socket.send(Message::Text(txt.into())).await.is_err() { break; }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            msg = socket.next() => {
                match msg {
                    Some(Ok(m)) => {
                        if matches!(m, axum::extract::ws::Message::Close(_)) { break; }
                    }
                    Some(Err(_)) => break,
                    None => break,
                }
            }
        }
    }
}

// ---- Prometheus ----

async fn metrics(State(state): State<Arc<AppState>>) -> Response {
    let snap = state.snapshot();
    let mut out = String::new();
    out.push_str("# HELP vitals_cpu_util CPU utilization (0-1)\n# TYPE vitals_cpu_util gauge\n");
    out.push_str(&format!("vitals_cpu_util {}\n", snap.cpu.util));
    out.push_str("# HELP vitals_cpu_temp_c CPU temperature celsius\n# TYPE vitals_cpu_temp_c gauge\n");
    if let Some(t) = snap.cpu.temp_c {
        out.push_str(&format!("vitals_cpu_temp_c {}\n", t));
    }
    out.push_str("# HELP vitals_package_w CPU package power watts\n# TYPE vitals_package_w gauge\n");
    if let Some(w) = snap.cpu.package_w {
        out.push_str(&format!("vitals_package_w {}\n", w));
    }
    if let Some(w) = snap.gpu.power_w {
        out.push_str(&format!("vitals_gpu_power_w {}\n", w));
    }
    out.push_str("# HELP vitals_mem_used_bytes memory used bytes\n# TYPE vitals_mem_used_bytes gauge\n");
    out.push_str(&format!("vitals_mem_used_bytes {}\n", (snap.mem.used_gb * 1e9) as i64));
    out.push_str("# HELP vitals_mem_pressure memory pressure (0 normal 1 warn 2 critical)\n# TYPE vitals_mem_pressure gauge\n");
    let p = match snap.mem.pressure.as_str() { "critical" => 2, "warn" => 1, _ => 0 };
    out.push_str(&format!("vitals_mem_pressure {}\n", p));
    out.push_str("# HELP vitals_disk_read_mbs disk read MB/s\n# TYPE vitals_disk_read_mbs gauge\n");
    out.push_str(&format!("vitals_disk_read_mbs {}\nvitals_disk_write_mbs {}\n", snap.disk.read_mbs, snap.disk.write_mbs));
    let rx: f64 = snap.net.values().map(|i| i.rx_mbs).sum();
    let tx: f64 = snap.net.values().map(|i| i.tx_mbs).sum();
    out.push_str(&format!("vitals_net_rx_mbs {}\nvitals_net_tx_mbs {}\n", rx, tx));
    if let Some(b) = &snap.battery {
        if let Some(pct) = b.pct {
            out.push_str(&format!("vitals_battery_pct {}\n", pct));
        }
    }
    out.push_str(&format!("vitals_self_cpu_pct {}\nvitals_self_rss_mb {}\n", snap.selfmon.cpu_pct, snap.selfmon.rss_mb));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CONTENT_TYPE,
        "text/plain; version=0.0.4".parse().unwrap(),
    );
    (StatusCode::OK, headers, out).into_response()
}

// ---- SPA ----

async fn spa(uri: axum::http::Uri, State(state): State<Arc<AppState>>) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    // SPA fallback：非资产路径回 index.html
    let resp = build_spa_response(path);
    if resp.status() == StatusCode::NOT_FOUND && !path.contains('.') {
        return build_spa_response("index.html");
    }
    let _ = state;
    resp
}
// ---- hub 代理（serve 模式 /api/v1/hub/* → hub_url，默认 127.0.0.1:8788；DESIGN M6）----

async fn hub_proxy(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    uri: axum::http::Uri,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let base = state
        .hub_url
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| "http://127.0.0.1:8788".to_string());
    let path = uri.path().trim_start_matches('/');
    let query: Vec<String> = q
        .iter()
        .filter(|(k, _)| k.as_str() != "token")
        .map(|(k, v)| format!("{}={}", k, v))
        .collect();
    let query = query.join("&");
    let token = state.config.read().unwrap().token.clone();
    match hub_fetch(&base, path, &query, &token).await {
        Ok((status, ctype, body)) => {
            let mut res = Response::new(axum::body::Body::from(body));
            *res.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
            if let Some(ct) = ctype {
                if let Ok(hv) = ct.parse() {
                    res.headers_mut().insert(axum::http::header::CONTENT_TYPE, hv);
                }
            }
            res.into_response()
        }
        Err(e) => (StatusCode::BAD_GATEWAY, format!("hub unreachable: {}", e)).into_response(),
    }
}

/// 裸 TCP GET（hub 响应 Connection: close，读到 EOF 即完整）
async fn hub_fetch(base: &str, path: &str, query: &str, token: &str) -> anyhow::Result<(u16, Option<String>, String)> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let rest = base.trim_start_matches("http://").trim_end_matches('/');
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(8788)),
        None => (rest.to_string(), 8788),
    };
    let url = format!(
        "/{}{}",
        path,
        if query.is_empty() { String::new() } else { format!("?{}", query) }
    );
    let mut stream = tokio::net::TcpStream::connect((host.as_str(), port)).await?;
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}:{}\r\nAuthorization: Bearer {}\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        url, host, port, token
    );
    stream.write_all(req.as_bytes()).await?;
    stream.flush().await?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await?;
    let hdr_end = buf
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| p + 4)
        .unwrap_or(buf.len());
    let head = String::from_utf8_lossy(&buf[..hdr_end]).to_string();
    let body = String::from_utf8_lossy(&buf[hdr_end..]).to_string();
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(502);
    let ctype = head
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("content-type:"))
        .map(|l| l[13..].trim().to_string());
    Ok((status, ctype, body))
}


// ---- powermetrics sudo 授权（osascript 管理员弹窗 → sudoers.d 免密）----

/// 特权助手状态（补22）：plist 装了没 / socket 活着没
async fn helper_status(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let installed = std::path::Path::new("/Library/LaunchDaemons/com.vitals.helper.plist").exists();
    let socket = std::path::Path::new(crate::collectors::power::HELPER_SOCK).exists();
    Json(serde_json::json!({ "installed": installed, "socket": socket })).into_response()
}

/// 安装 root LaunchDaemon（补22）：helper 二进制从 App Resources 拷到
/// /Library/PrivilegedHelperTools + plist + launchctl bootstrap；一次管理员弹窗。
async fn helper_install(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    match tokio::task::spawn_blocking(crate::collectors::power::install_helper).await {
        Ok(Ok(msg)) => {
            state.power_wake.notify_one();
            Json(serde_json::json!({ "ok": true, "detail": msg })).into_response()
        }
        Ok(Err(e)) => Json(serde_json::json!({ "ok": false, "detail": e.to_string() })).into_response(),
        Err(e) => Json(serde_json::json!({ "ok": false, "detail": e.to_string() })).into_response(),
    }
}

#[derive(Deserialize)]
struct PowerSudoPatch {
    enable: bool,
}

async fn power_sudo(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<PowerSudoPatch>,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let r = if body.enable {
        tokio::task::spawn_blocking(crate::collectors::power::install_sudoers).await
    } else {
        tokio::task::spawn_blocking(crate::collectors::power::revoke_sudoers).await
    };
    match r {
        Ok(Ok(msg)) => {
            if body.enable {
                {
                    let mut cfg = state.config.write().unwrap();
                    cfg.powermetrics_enabled = true;
                    let _ = cfg.save();
                }
                state.power_wake.notify_one();
            }
            Json(serde_json::json!({ "ok": true, "detail": msg })).into_response()
        }
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("task: {}", e)).into_response(),
    }
}


// ---- 前端 JS 错误遥测（白屏排查：window.onerror/ErrorBoundary 都打到这里）----

async fn client_log(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    body: String,
) -> Response {
    if !addr.ip().is_loopback() && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    // 追加到 client-errors.log（限长 512KB，超了截断重写）
    let path = match crate::app_support_dir() {
        Ok(d) => d.join("client-errors.log"),
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "no support dir").into_response(),
    };
    let line = format!("{} {}\n", chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true), body.replace('\n', " "));
    let p2 = path.clone();
    let _ = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        if let Ok(meta) = std::fs::metadata(&p2) {
            if meta.len() > 512 * 1024 {
                let _ = std::fs::rename(&p2, p2.with_extension("log.1"));
            }
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p2) {
            let _ = f.write_all(line.as_bytes());
        }
    }).await;
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[cfg(test)]
mod tests {
    use super::query_param;

    #[test]
    fn query_param_extracts_and_decodes() {
        assert_eq!(query_param("a=1&token=abc123", "token").as_deref(), Some("abc123"));
        assert_eq!(query_param("token=a%2Fb&x=1", "token").as_deref(), Some("a/b"));
        assert_eq!(query_param("series=cpu.util&from=1", "token"), None);
        assert_eq!(query_param("", "token"), None);
        // 残缺的 % 序列原样保留，不 panic
        assert_eq!(query_param("token=ab%", "token").as_deref(), Some("ab%"));
        assert_eq!(query_param("token=%zz", "token").as_deref(), Some("%zz"));
        // 前缀相同的键不误匹配
        assert_eq!(query_param("token2=x", "token"), None);
    }
}
