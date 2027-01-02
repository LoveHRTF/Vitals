//! Routes: `/api/v1/*`, the WebSocket `/api/v1/stream`, `/metrics` and the SPA.
//! Auth: loopback is exempt; a remote request must present an access token (`?token=`,
//! `Authorization: Bearer` or `X-Vitals-Token`). `/api/v1/auth` needs no auth (the sign-in page asks it
//! whether it is signed in); `/api/v1/tokens*` is loopback only.
//! Routes that change settings or show secrets also need the app key (see `AppState::app_key`).

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use tokio::sync::broadcast;

use crate::api::{build_spa_response, AppState};
use crate::types::Annotation;

pub fn router(state: Arc<AppState>) -> Router {
    // Settings: only the native app's own windows have the key.
    let settings = Router::new()
        .route("/api/v1/config", post(post_config))
        .route("/api/v1/power/sudo", post(power_sudo))
        .route("/api/v1/helper/install", post(helper_install))
        .route("/api/v1/tokens", get(list_tokens).post(create_token))
        .route("/api/v1/tokens/{id}", axum::routing::delete(delete_token))
        .layer(axum::middleware::from_fn_with_state(state.clone(), require_app));
    let api = Router::new()
        .route("/api/v1/snapshot", get(snapshot))
        .route("/api/v1/device", get(device))
        .route("/api/v1/history", get(history))
        .route("/api/v1/export", get(export))
        .route("/api/v1/annotations", get(list_annotations).post(add_annotation))
        .route("/api/v1/config", get(get_config))
        .route("/api/v1/collectors", get(collectors))
        .route("/api/v1/stream", get(ws_stream))
        .route("/api/v1/smart/{bsd}", get(smart_report))
        .route("/api/v1/helper/status", get(helper_status))
        .route("/api/v1/client-log", post(client_log))
        .route("/metrics", get(metrics))
        .merge(settings)
        .layer(axum::middleware::from_fn_with_state(state.clone(), require_auth))
        .with_state(state.clone());

    Router::new()
        .merge(api)
        .route("/api/v1/auth", get(auth_check))
        .fallback(spa)
        .with_state(state)
}

async fn require_app(State(state): State<Arc<AppState>>, req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let given = req.headers().get("x-vitals-app").and_then(|v| v.to_str().ok());
    if !state.app_key_ok(given) {
        return (StatusCode::FORBIDDEN, "settings are changed in the Vitals app").into_response();
    }
    next.run(req).await
}

/// Auth for all of `/api/v1/*` and `/metrics` (not the SPA's static files). Handlers that check again do
/// so as defence in depth. Exception: `POST /api/v1/annotations` may carry the token in its JSON body,
/// which the middleware cannot read, so that handler checks for itself.
async fn require_auth(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if state.trusted(&addr) {
        return next.run(req).await;
    }
    if !addr.ip().is_loopback() && !state.remote_allowed() {
        return (StatusCode::FORBIDDEN, "local network access is off").into_response();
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

/// Reads one parameter from the raw query string and percent-decodes it.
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

/// The secret a request presents: `?token=`, then `Authorization: Bearer`, then `X-Vitals-Token`; the first one found wins.
fn presented_token(headers: &HeaderMap, query_token: Option<&str>) -> Option<String> {
    if let Some(t) = query_token.filter(|t| !t.is_empty()) {
        return Some(t.to_string());
    }
    if let Some(t) = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|a| a.strip_prefix("Bearer ")) {
        return Some(t.trim().to_string());
    }
    headers.get("x-vitals-token").and_then(|v| v.to_str().ok()).map(|t| t.trim().to_string())
}

/// Whether the presented secret is an access token. With no tokens configured nobody passes (not everybody).
fn token_ok(state: &AppState, headers: &HeaderMap, query_token: Option<&str>) -> bool {
    // Loopback is the caller's business; only the token is checked here.
    presented_token(headers, query_token).is_some_and(|t| state.check_token(&t).is_some())
}

/// The sign-in page's first question: is this request signed in? Not behind the auth middleware, because a
/// device that is not signed in must be able to ask. The answer carries the theme, colour scheme and
/// language so that the sign-in page can match the desktop, and nothing else.
async fn auth_check(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let local = addr.ip().is_loopback();
    // The LAN switch does not apply to a loopback connection (under --require-token it still needs a token).
    let lan = local || state.remote_allowed();
    let presented = presented_token(&headers, q.token.as_deref());
    let ok = state.trusted(&addr) || (lan && presented.as_deref().is_some_and(|t| state.check_token(t).is_some()));
    if !ok && presented.is_some() {
        // Answer a wrong guess slowly. A 256-bit secret cannot be guessed anyway; this only discourages
        // hammering the endpoint.
        tokio::time::sleep(tokio::time::Duration::from_millis(400)).await;
    }
    let cfg = state.config.read().unwrap();
    Json(serde_json::json!({
        "ok": ok,
        "local": local,
        "lan": lan,
        "theme": cfg.theme,
        "color_scheme": cfg.color_scheme,
        "language": cfg.language,
    }))
    .into_response()
}

/// Tokens are managed on this Mac only: a signed-in remote device cannot see the other tokens, or create
/// or delete any.
fn tokens_local_only(addr: &std::net::SocketAddr) -> Option<Response> {
    (!addr.ip().is_loopback()).then(|| (StatusCode::FORBIDDEN, "tokens are managed on the Mac itself").into_response())
}

fn tokens_response(state: &AppState) -> Response {
    let used = state.token_used.lock().unwrap().clone();
    let list: Vec<_> = state
        .config
        .read()
        .unwrap()
        .tokens
        .iter()
        .map(|t| serde_json::json!({ "id": t.id, "name": t.name, "token": t.token, "created": t.created, "last_used": used.get(&t.id) }))
        .collect();
    Json(list).into_response()
}

fn save_tokens(state: &AppState) -> Option<Response> {
    let cfg = state.config.read().unwrap().clone();
    cfg.save().err().map(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("could not save: {e}")).into_response())
}

async fn list_tokens(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
) -> Response {
    tokens_local_only(&addr).unwrap_or_else(|| tokens_response(&state))
}

#[derive(Deserialize, Default)]
struct NewToken {
    #[serde(default)]
    name: String,
}

async fn create_token(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    body: Option<Json<NewToken>>,
) -> Response {
    if let Some(no) = tokens_local_only(&addr) {
        return no;
    }
    let name = body.map(|Json(b)| b.name).unwrap_or_default();
    {
        let mut cfg = state.config.write().unwrap();
        if cfg.tokens.len() >= 32 {
            return (StatusCode::BAD_REQUEST, "too many tokens (32 at most)").into_response();
        }
        cfg.add_token(&name);
    }
    save_tokens(&state).unwrap_or_else(|| tokens_response(&state))
}

async fn delete_token(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    if let Some(no) = tokens_local_only(&addr) {
        return no;
    }
    if !state.config.write().unwrap().remove_token(&id) {
        return (StatusCode::NOT_FOUND, "no such token").into_response();
    }
    state.token_used.lock().unwrap().remove(&id);
    save_tokens(&state).unwrap_or_else(|| tokens_response(&state))
}

async fn snapshot(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let mut snap = state.snapshot();
    snap.config_rev = state.config_rev.load(std::sync::atomic::Ordering::Relaxed);
    // External clients keep the original history block. The UI fills its charts
    // from the history endpoint and live updates, so it can skip this work.
    if q.history.as_deref() == Some("0") {
        return Json(snap).into_response();
    }
    let disk_names: Vec<String> = snap
        .disk
        .devices
        .iter()
        .flat_map(|d| [format!("disk.{}.read_mbs", d.name), format!("disk.{}.write_mbs", d.name)])
        .collect();
    let mut names: Vec<&str> = crate::store::DEFAULT_SERIES.to_vec();
    names.extend(disk_names.iter().map(|s| s.as_str()));
    let fan_names: Vec<_> = snap.fans.iter().filter_map(|fan| fan.index())
        .map(|i| format!("fan.{i}.rpm")).collect();
    names.extend(fan_names.iter().map(String::as_str));
    snap.history = Some(crate::types::HistoryBlock {
        window_s: 300,
        step_s: state.config.read().unwrap().sample_interval_s,
        series: state.ring.series(300, &names),
    });
    Json(snap).into_response()
}

// Only return cached reports. A request never starts a new device scan.
async fn smart_report(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(bsd): axum::extract::Path<String>,
) -> Response {
    let report = state.last_snapshot.lock().unwrap().ssds.iter()
        .find(|disk| disk.bsd == bsd).and_then(|disk| disk.report.clone());
    let mut response = Json(report.as_deref()).into_response();
    response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    response
}

async fn device(State(state): State<Arc<AppState>>) -> Json<crate::types::DeviceInfo> {
    // The copy in the latest sample is refreshed (free space, uptime); before the first sample, use the startup copy.
    let latest = state.last_snapshot.lock().unwrap().device.clone();
    Json(if latest.model.is_empty() { state.device.clone() } else { latest })
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
    history: Option<String>,
    live: Option<String>,
}

#[derive(Deserialize)]
struct HistoryQuery {
    series: String,
    from: i64,
    to: i64,
    #[serde(default)]
    step: Option<String>, // "auto" or a number of seconds
}

async fn history(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HistoryQuery>,
) -> Response {
    // Auth is done by the require_auth middleware.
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

#[derive(Deserialize)]
struct ExportQuery {
    series: String,
    from: i64,
    to: i64,
    #[serde(default)]
    format: Option<String>, // "csv" (default) or "json"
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
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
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
        ("text/csv", history_csv(&data))
    };
    let mut res = Response::new(axum::body::Body::from(body));
    res.headers_mut().insert(axum::http::header::CONTENT_TYPE, ctype.parse().unwrap());
    res.headers_mut().insert(
        axum::http::header::CONTENT_DISPOSITION,
        format!("attachment; filename=\"{}\"", filename).parse().unwrap(),
    );
    res.into_response()
}

fn history_csv(data: &BTreeMap<String, Vec<(i64, f64)>>) -> String {
    use std::fmt::Write;

    let mut csv = String::from("ts");
    for name in data.keys() {
        csv.push(',');
        if name.contains(['"', '\r', '\n', ',']) {
            write!(csv, "\"{}\"", name.replace('"', "\"\"")).unwrap();
        } else {
            csv.push_str(name);
        }
    }
    csv.push('\n');
    // Merge sorted series by timestamp. A missing sample leaves its cell empty.
    let mut columns: Vec<_> = data.values().map(|points| points.iter().peekable()).collect();
    while let Some(ts) = columns.iter_mut().filter_map(|col| col.peek().map(|p| p.0)).min() {
        write!(csv, "{ts}").unwrap();
        for col in &mut columns {
            csv.push(',');
            if let Some((_, value)) = col.next_if(|p| p.0 == ts) {
                if value.is_finite() {
                    write!(csv, "{value}").unwrap();
                }
            }
        }
        csv.push('\n');
    }
    csv
}

async fn list_annotations(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<RangeQuery>,
) -> Response {
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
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
    if !state.trusted(&addr) && !token_ok(&state, &headers, body.token.as_deref()) {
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
    autostart: Option<bool>,
    hidden_cards: Option<Vec<String>>,
    card_order: Option<Vec<String>>,
    panel_order: Option<Vec<String>>,
    panel_hidden: Option<Vec<String>>,
    gauge_order: Option<Vec<String>>,
    gauge_hidden: Option<Vec<String>>,
    card_sizes: Option<std::collections::HashMap<String, u8>>,
    custom_series: Option<Vec<String>>,
    language: Option<crate::config::Language>,
    toolbar_time_controls: Option<bool>,
    tray_readout: Option<bool>,
    tray_popover: Option<bool>,
    sample_interval_s: Option<u32>,
    log_retention_days: Option<u32>,
    cpu_display_mode: Option<String>,
    theme: Option<String>,
    color_scheme: Option<String>,
    dock_icon: Option<bool>,
}

/// The config plus live service facts (LAN URL, start time, build); shared by GET and POST.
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
        "powermetrics_enabled": cfg.powermetrics_enabled,
        "autostart": crate::service::is_installed(),
        "lan_url": lan_url,
        "mdns_name": if lan { "vitals.local" } else { "" },
        "running": true,
        "started_ms": state.started_ms,
        "build": crate::BUILD_ID,
        "hidden_cards": cfg.hidden_cards,
        "card_order": cfg.card_order,
        "panel_order": cfg.panel_order,
        "panel_hidden": cfg.panel_hidden,
        "gauge_order": cfg.gauge_order,
        "gauge_hidden": cfg.gauge_hidden,
        "card_sizes": cfg.card_sizes,
        "custom_series": cfg.custom_series,
        "language": cfg.language,
        "toolbar_time_controls": cfg.toolbar_time_controls,
        "tray_readout": cfg.tray_readout,
        "tray_popover": cfg.tray_popover,
        "rev": state.config_rev.load(std::sync::atomic::Ordering::Relaxed),
        "sample_interval_s": cfg.sample_interval_s,
        "log_retention_days": cfg.log_retention_days,
        "cpu_display_mode": cfg.cpu_display_mode,
        "theme": cfg.theme,
        "color_scheme": cfg.color_scheme,
        "dock_icon": cfg.dock_icon,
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
    // Auth is done by the require_auth middleware.
    let _ = (&addr, &headers);
    {
        let mut cfg = state.config.write().unwrap();
        if let Some(p) = patch.port {
            if p == 0 {
                return (StatusCode::BAD_REQUEST, "port must be between 1 and 65535").into_response();
            }
            cfg.port = p;
        }
        if let Some(l) = patch.lan_enabled {
            cfg.lan_enabled = l;
        }
        if let Some(pm) = patch.powermetrics_enabled {
            cfg.powermetrics_enabled = pm;
        }
        use crate::config::clean_card_ids;
        if let Some(hc) = patch.hidden_cards {
            cfg.hidden_cards = clean_card_ids(hc);
        }
        if let Some(co) = patch.card_order {
            cfg.card_order = clean_card_ids(co);
        }
        if let Some(ids) = patch.panel_order {
            cfg.panel_order = Some(clean_card_ids(ids));
        }
        if let Some(ids) = patch.panel_hidden {
            cfg.panel_hidden = Some(clean_card_ids(ids));
        }
        if let Some(ids) = patch.gauge_order {
            cfg.gauge_order = clean_card_ids(ids);
        }
        if let Some(ids) = patch.gauge_hidden {
            cfg.gauge_hidden = clean_card_ids(ids);
        }
        if let Some(cs) = patch.card_sizes {
            cfg.card_sizes = cs;
        }
        if let Some(secs) = patch.sample_interval_s {
            let secs = crate::config::snap_sample_interval(secs);
            if secs != cfg.sample_interval_s {
                cfg.sample_interval_s = secs;
                state.sample_wake.notify_one();
            }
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
        if let Some(lang) = patch.language { cfg.language = lang; }
        if let Some(t) = patch.theme {
            if let Some(theme) = crate::config::canonical_theme(&t) {
                cfg.theme = theme.to_string();
            }
        }
        if let Some(scheme) = patch.color_scheme {
            if crate::config::COLOR_SCHEMES.contains(&scheme.as_str()) {
                cfg.color_scheme = scheme;
            }
        }
        if let Some(dock) = patch.dock_icon {
            cfg.dock_icon = dock;
        }
        if let Some(tt) = patch.toolbar_time_controls {
            cfg.toolbar_time_controls = tt;
        }
        if let Some(tr) = patch.tray_readout {
            cfg.tray_readout = tr;
        }
        if let Some(tp) = patch.tray_popover {
            cfg.tray_popover = tp;
        }
        if let Err(e) = cfg.save() {
            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
        }
        // Bump the revision while still holding the write lock: whoever reads the new revision is sure to
        // read the new content.
        state.config_rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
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

async fn ws_stream(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    // Remember which token a remote connection came in with: when that token is removed, the stream ends too.
    let remote = !addr.ip().is_loopback();
    let session = presented_token(&headers, q.token.as_deref()).and_then(|t| state.check_token(&t).map(|id| (id, t)));
    if !state.trusted(&addr) && session.is_none() {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let session = if state.trusted(&addr) { None } else { session };
    let live = q.live.as_deref() == Some("1");
    ws.on_upgrade(move |socket| handle_ws(socket, state, remote, session, live))
}

async fn handle_ws(mut socket: axum::extract::ws::WebSocket, state: Arc<AppState>, remote: bool, session: Option<(String, String)>, live: bool) {
    use axum::extract::ws::Message;
    use futures::StreamExt;
    let mut rx = state.tx.subscribe();
    loop {
        tokio::select! {
            r = rx.recv() => {
                match r {
                    Ok(f) => {
                        // Once LAN access is turned off, a remote client's open stream ends here.
                        if remote && !state.remote_allowed() { break; }
                        if let Some((id, secret)) = &session {
                            if !state.token_alive(id, secret) { break; }
                        }
                        let Some(txt) = f.message(live) else { continue };
                        if socket.send(Message::Text(txt)).await.is_err() { break; }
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
    if let Some(mb) = snap.selfmon.footprint_mb {
        out.push_str(&format!("vitals_self_footprint_mb {mb}\n"));
    }
    if let Some(mb) = snap.selfmon.webkit_mb {
        out.push_str(&format!("vitals_webkit_footprint_mb {mb}\n"));
    }
    out.push_str(&format!("vitals_self_cpu_pct {}\nvitals_self_rss_mb {}\n", snap.selfmon.cpu_pct, snap.selfmon.rss_mb));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CONTENT_TYPE,
        "text/plain; version=0.0.4".parse().unwrap(),
    );
    (StatusCode::OK, headers, out).into_response()
}

async fn spa(uri: axum::http::Uri, State(state): State<Arc<AppState>>) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    if path.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    // SPA fallback: a path that is not an asset gets index.html.
    let resp = build_spa_response(path);
    if resp.status() == StatusCode::NOT_FOUND && !path.contains('.') {
        return build_spa_response("index.html");
    }
    let _ = state;
    resp
}

async fn helper_status(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    let installed = std::path::Path::new("/Library/LaunchDaemons/com.vitals.helper.plist").exists();
    let socket = std::path::Path::new(crate::collectors::power::HELPER_SOCK).exists();
    Json(serde_json::json!({ "installed": installed, "socket": socket })).into_response()
}

/// Installs the root LaunchDaemon: copies the helper binary from the app's Resources to
/// /Library/PrivilegedHelperTools, writes the plist and runs `launchctl bootstrap`. One administrator prompt.
async fn helper_install(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    // A window may be closed or reloaded during authorization. Let the bounded
    // installation and the collector wake-up finish independently of its HTTP request.
    let wake = state.power_wake.clone();
    let task = tokio::spawn(async move {
        let message = crate::collectors::power::install_helper().await?;
        wake.notify_one();
        Ok::<_, anyhow::Error>(message)
    });
    match task.await.unwrap_or_else(|err| Err(err.into())) {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "detail": msg })).into_response(),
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
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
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
                    state.config_rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                state.power_wake.notify_one();
            }
            Json(serde_json::json!({ "ok": true, "detail": msg })).into_response()
        }
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("task: {}", e)).into_response(),
    }
}

async fn client_log(
    State(state): State<Arc<AppState>>,
    axum::extract::connect_info::ConnectInfo(addr): axum::extract::connect_info::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    body: String,
) -> Response {
    if !state.trusted(&addr) && !token_ok(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "token required").into_response();
    }
    // Errors reported by the front end (window.onerror, ErrorBoundary) go to client-errors.log, rotated at 512 KB.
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
    use super::{history_csv, query_param, BTreeMap};

    #[test]
    fn csv_aligns_points_by_timestamp_across_gaps_and_missing_values() {
        let data = BTreeMap::from([
            ("cpu.util".into(), vec![(10, 0.5), (20, f64::NAN), (100, 0.0)]),
            ("cpu.core.0".into(), vec![(12, 0.25), (100, 0.75), (120, 1.0)]),
        ]);
        assert_eq!(
            history_csv(&data),
            "ts,cpu.core.0,cpu.util\n10,,0.5\n12,0.25,\n20,,\n100,0.75,0\n120,1,\n"
        );
    }

    #[test]
    fn query_param_extracts_and_decodes() {
        assert_eq!(query_param("a=1&token=abc123", "token").as_deref(), Some("abc123"));
        assert_eq!(query_param("token=a%2Fb&x=1", "token").as_deref(), Some("a/b"));
        assert_eq!(query_param("series=cpu.util&from=1", "token"), None);
        assert_eq!(query_param("", "token"), None);
        // A broken % sequence is kept as is, without a panic.
        assert_eq!(query_param("token=ab%", "token").as_deref(), Some("ab%"));
        assert_eq!(query_param("token=%zz", "token").as_deref(), Some("%zz"));
        // A key that only shares a prefix does not match.
        assert_eq!(query_param("token2=x", "token"), None);
    }
}
