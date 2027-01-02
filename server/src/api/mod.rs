//! The HTTP server: REST API, WebSocket stream, embedded SPA and Prometheus metrics.

pub mod routes;

use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use tokio::sync::broadcast;
use axum::response::IntoResponse;

use crate::collectors::{CollectorSet, PowerManager};
use crate::config::Config;
use crate::store::{Db, Ring};
use crate::types::{Frame, Snapshot};

/// Each wire format is encoded at most once, on demand after authorization.
/// Utf8Bytes clones share the payload while each socket writes independently.
pub struct Published {
    snapshot: Arc<Snapshot>,
    live: std::sync::OnceLock<Option<axum::extract::ws::Utf8Bytes>>,
    legacy: std::sync::OnceLock<Option<axum::extract::ws::Utf8Bytes>>,
}

impl Published {
    fn new(snapshot: Arc<Snapshot>) -> Self {
        Self { snapshot, live: Default::default(), legacy: Default::default() }
    }

    fn message(&self, live: bool) -> Option<axum::extract::ws::Utf8Bytes> {
        let cache = if live { &self.live } else { &self.legacy };
        cache.get_or_init(|| {
            let snapshot = self.snapshot.as_ref();
            let data = if live { serde_json::to_string(snapshot) }
                else { serde_json::to_string(&Frame::from(snapshot)) };
            data.ok().map(Into::into)
        }).clone()
    }
}

pub struct AppState {
    /// Actual listener, independent of a pending config change. Zero until bind succeeds.
    pub bound_port: std::sync::atomic::AtomicU16,
    pub config: RwLock<Config>,
    pub db: Arc<Db>,
    pub ring: Arc<Ring>,
    pub collectors: Mutex<CollectorSet>,
    pub power: Arc<Mutex<crate::collectors::PowerState>>,
    /// Asks for an immediate powermetrics retry (after the sudoers rule is installed).
    pub power_wake: Arc<tokio::sync::Notify>,
    /// Ends the sampler's current wait, so a new sampling interval applies at once.
    pub sample_wake: tokio::sync::Notify,
    pub tx: broadcast::Sender<Arc<Published>>,
    pub started_ms: i64,
    pub mdns: Mutex<Option<crate::mdns::MdnsHandle>>,
    pub device: crate::types::DeviceInfo,
    pub last_snapshot: Mutex<Arc<Snapshot>>,
    /// +1 on every config save; sent with snapshots and config responses (see `Snapshot::config_rev`).
    pub config_rev: std::sync::atomic::AtomicU64,
    /// When each access token last passed auth (token id → Unix seconds). In memory only; shown as "last used".
    pub token_used: Mutex<std::collections::HashMap<String, i64>>,
    /// Started with `--lan`: applies to this process only and is not written to config.json, so that
    /// one use does not leave the machine exposed for good.
    pub lan_override: bool,
    /// Started with `--require-token`: loopback requests need a token too. For use behind a reverse
    /// proxy or an SSH tunnel, where every request looks local.
    pub require_token: bool,
    /// The native app makes a random key at launch and gives it to its own windows. Routes that
    /// change settings or show secrets need it, so a browser page cannot reach them. `None`: those
    /// routes are closed.
    pub app_key: Option<String>,
    /// Started with `--bind`: the user chose the listen address, so the LAN switch does not decide whether
    /// remote requests are served.
    pub bind_override: bool,
}

impl AppState {
    pub fn lan_effective(&self) -> bool {
        self.lan_override || self.config.read().unwrap().lan_enabled
    }

    /// Whether a non-loopback request may be served. Turning LAN off rebinds the listener to 127.0.0.1, but
    /// open keep-alive connections and WebSockets stay alive, so every request and every frame asks again.
    pub fn remote_allowed(&self) -> bool {
        self.bind_override || self.lan_effective()
    }

    /// Whether the request carries the app key (header `X-Vitals-App`).
    pub fn app_key_ok(&self, presented: Option<&str>) -> bool {
        key_matches(self.app_key.as_deref(), presented)
    }

    /// True when the connection needs no token.
    pub fn trusted(&self, addr: &std::net::SocketAddr) -> bool {
        addr.ip().is_loopback() && !self.require_token
    }

    /// Returns the id of the token the secret belongs to, and records the time of use.
    pub fn check_token(&self, presented: &str) -> Option<String> {
        let id = self.config.read().unwrap().token_matching(presented)?.id.clone();
        self.token_used.lock().unwrap().insert(id.clone(), chrono::Utc::now().timestamp());
        Some(id)
    }

    /// Whether the token still exists with the same secret. An open WebSocket
    /// asks on every frame.
    pub fn token_alive(&self, id: &str, secret: &str) -> bool {
        self.config.read().unwrap().tokens.iter().any(|t| t.id == id && t.token == secret)
    }

    pub fn snapshot(&self) -> Snapshot {
        self.last_snapshot.lock().unwrap().as_ref().clone()
    }
}

/// No key on either side never matches: a server without an app has no open settings routes.
fn key_matches(key: Option<&str>, given: Option<&str>) -> bool {
    match (key, given) {
        (Some(key), Some(given)) if !key.is_empty() => crate::config::same_secret(key, given),
        _ => false,
    }
}

pub async fn serve(opts: crate::ServeOpts) -> anyhow::Result<()> {
    let mut config = Config::load();
    if opts.port != 0 {
        config.port = opts.port;
    }
    if let Some(t) = opts.token {
        config.set_command_line_token(&t);
    }
    config.save()?;

    let db_path = crate::app_support_dir()?.join("vitals.db");
    let db = Arc::new(Db::open(&db_path)?);
    let ring = Arc::new(Ring::new());
    let (tx, _) = broadcast::channel::<Arc<Published>>(64);
    let power_mgr = PowerManager::new();
    let power_wake = power_mgr.wake.clone();
    let power = power_mgr.spawn();
    let collectors = CollectorSet::new();
    let device = collectors.device.clone();

    let state = Arc::new(AppState {
        bound_port: std::sync::atomic::AtomicU16::new(0),
        config: RwLock::new(config.clone()),
        db: db.clone(),
        ring: ring.clone(),
        collectors: Mutex::new(collectors),
        power: power.clone(),
        power_wake,
        sample_wake: tokio::sync::Notify::new(),
        tx: tx.clone(),
        started_ms: chrono::Utc::now().timestamp_millis(),
        mdns: Mutex::new(None),
        device: device.clone(),
        last_snapshot: Mutex::new(Arc::new(Snapshot::default())),
        config_rev: std::sync::atomic::AtomicU64::new(1),
        token_used: Mutex::new(std::collections::HashMap::new()),
        lan_override: opts.lan,
        bind_override: opts.bind.is_some(),
        require_token: opts.require_token,
        app_key: opts.app_key.clone(),
    });

    if let Some(on_state) = opts.on_state {
        on_state(Arc::downgrade(&state));
    }

    // Mark a recent reboot (uptime under 1 h) on the timeline.
    if device.uptime_s > 0 && device.uptime_s < 3600 {
        let mins = device.uptime_s / 60;
        let _ = db.add_annotation(
            chrono::Utc::now().timestamp(),
            &format!("系统重启（uptime {} 分钟）", mins),
            &["reboot".to_string(), "service".to_string()],
            None,
            None,
            "service",
        );
    }

    // Tick loop: sample at the configured interval, then feed the ring, the database and the WebSocket subscribers.
    {
        let st = state.clone();
        tokio::spawn(async move {
            let mut compaction_at = Instant::now();
            // Sample once and discard the result before recording: CPU utilisation and the disk and network
            // rates are differences between two samples, so the first round reads 0 and would draw a drop to
            // zero on the charts at every start.
            {
                let mut cols = st.collectors.lock().unwrap();
                let _ = cols.sample(0.001, &st.power);
            }
            tokio::time::sleep(tokio::time::Duration::from_millis(400)).await;
            let mut last = Instant::now() - std::time::Duration::from_millis(400);
            loop {
                let dt = last.elapsed().as_secs_f64();
                last = Instant::now();
                let parts = {
                    let mut cols = st.collectors.lock().unwrap();
                    cols.sample(dt.max(0.001), &st.power)
                };
                let now_ms = chrono::Utc::now().timestamp_millis();
                let now_s = now_ms / 1000;
                let iso = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(now_ms)
                    .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
                    .unwrap_or_default();
                let snap = Snapshot {
                    ts: iso,
                    ts_ms: now_ms,
                    // The collectors' copy is refreshed (root volume free space every 60 s, uptime every
                    // round); `st.device` is the startup snapshot.
                    device: parts.device,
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
                    config_rev: st.config_rev.load(std::sync::atomic::Ordering::Relaxed),
                };
                st.ring.push(&snap);
                if let Err(e) = st.db.insert_sample(now_s, &snap) {
                    // Log it: with a wrong column count every insert fails, and nobody would notice.
                    tracing::warn!("insert_sample failed: {}", e);
                }
                let snap = Arc::new(snap);
                *st.last_snapshot.lock().unwrap() = snap.clone();
                if st.tx.receiver_count() != 0 {
                    let _ = st.tx.send(Arc::new(Published::new(snap)));
                }

                if compaction_at.elapsed().as_secs() >= 3600 {
                    compaction_at = Instant::now();
                    let db2 = st.db.clone();
                    let retention = st.config.read().unwrap().log_retention_days as i64;
                    tokio::task::spawn_blocking(move || {
                        if let Err(e) = db2.compact(retention) {
                            tracing::warn!("compaction failed: {}", e);
                        }
                    });
                }

                let waiting = Instant::now();
                loop {
                    let interval = st.config.read().unwrap().sample_interval_s.max(1) as u64;
                    let left = std::time::Duration::from_secs(interval).saturating_sub(waiting.elapsed());
                    if left.is_zero() {
                        break;
                    }
                    tokio::select! {
                        _ = tokio::time::sleep(left) => break,
                        // The interval changed: wait only what the new one still needs.
                        _ = st.sample_wake.notified() => {}
                    }
                }
            }
        });
    }

    // Advertise over mDNS while LAN access is on.
    {
        let st = state.clone();
        tokio::spawn(async move {
            let mut last: Option<(bool, u16)> = None;
            loop {
                let port = st.bound_port.load(std::sync::atomic::Ordering::Acquire);
                let cur = (st.lan_effective() && port != 0, port);
                if last != Some(cur) {
                    let (lan, port) = cur;
                    last = Some(cur);
                    let mut h = st.mdns.lock().unwrap();
                    *h = if lan {
                        match crate::mdns::register(port) {
                            Ok(handle) => {
                                tracing::info!("mDNS registered _vitals._tcp port {}", port);
                                Some(handle)
                            }
                            Err(e) => {
                                tracing::warn!("mDNS register failed: {}", e);
                                None
                            }
                        }
                    } else {
                        None
                    };
                }
                tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;
            }
        });
    }

    // Rebind the listener when the LAN setting or the port changes.
    let app = routes::router(state.clone());
    let st2 = state.clone();
    let bind_override = opts.bind.clone();
    tokio::spawn(async move {
        use std::net::SocketAddr;
        let mut serve_handle: Option<tokio::task::JoinHandle<()>> = None;
        let mut last: Option<(bool, u16)> = None;
        loop {
            let (lan, port) = (st2.lan_effective(), st2.config.read().unwrap().port);
            if last != Some((lan, port)) || serve_handle.is_none() {
                // Changing the bind address on the same port requires releasing it first.
                // For a different port, keep the old listener alive until the new bind succeeds.
                if last.is_some_and(|(_, old)| old == port) || bind_override.is_some() {
                    st2.bound_port.store(0, std::sync::atomic::Ordering::Release);
                    if let Some(h) = serve_handle.take() {
                        h.abort();
                        let _ = h.await;
                    }
                }
                let bind_addr = if lan {
                    format!("0.0.0.0:{}", port)
                } else {
                    bind_override
                        .clone()
                        .unwrap_or_else(|| format!("127.0.0.1:{}", port))
                };
                match tokio::net::TcpListener::bind(&bind_addr).await {
                    Ok(listener) => {
                        let Ok(addr) = listener.local_addr() else { continue };
                        st2.bound_port.store(addr.port(), std::sync::atomic::Ordering::Release);
                        if let Some(old) = serve_handle.take() { old.abort(); }
                        tracing::info!("vitalsd listening on {} (lan={})", addr, lan);
                        let app2 = app.clone();
                        serve_handle = Some(tokio::spawn(async move {
                            if let Err(e) = axum::serve(
                                listener,
                                app2.into_make_service_with_connect_info::<SocketAddr>(),
                            )
                            .await
                            {
                                tracing::error!("serve error: {}", e);
                            }
                        }));
                    }
                    Err(e) => {
                        tracing::error!("bind {} failed: {}", bind_addr, e);
                        // Do not advance last. Retry the requested port while it is busy.
                        tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
                        continue;
                    }
                }
                last = Some((lan, port));
            }
            tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
        }
    });

    // Keep the main task alive until the process is told to exit.
    tokio::signal::ctrl_c().await.ok();
    Ok(())
}

pub fn build_spa_response(path: &str) -> axum::response::Response {
    use axum::http::{header, StatusCode};
    let asset = assets::get(path);
    match asset {
        Some(content) => {
            let ext = path.rsplit('.').next().unwrap_or("");
            let mime = match ext {
                "html" => "text/html; charset=utf-8",
                "js" => "text/javascript; charset=utf-8",
                "css" => "text/css; charset=utf-8",
                "json" => "application/json",
                "svg" => "image/svg+xml",
                "png" => "image/png",
                "ico" => "image/x-icon",
                "woff" => "font/woff",
                "woff2" => "font/woff2",
                _ => "application/octet-stream",
            };
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, mime.parse().unwrap());
            // index.html must be no-store: otherwise WKWebView caches the old HTML, which references the old
            // hashed JS, and the webview keeps running the old front end after an app restart.
            // Hashed js/css names change with their content, so those can be cached.
            let cache = if ext == "html" {
                "no-store, no-cache, must-revalidate"
            } else {
                "public, max-age=3600, immutable"
            };
            headers.insert(header::CACHE_CONTROL, cache.parse().unwrap());
            (StatusCode::OK, headers, content.data.into_owned()).into_response()
        }
        None => {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, "text/plain".parse().unwrap());
            (StatusCode::NOT_FOUND, headers, "not found".to_string()).into_response()
        }
    }
}

#[derive(rust_embed::RustEmbed)]
#[folder = "../web/dist"]
pub struct Assets;

pub use Assets as assets;

#[cfg(test)]
mod tests {
    use super::key_matches;

    #[test]
    fn stream_payload_is_lazy_and_shared_per_format() {
        let event = super::Published::new(Default::default());
        assert!(event.live.get().is_none() && event.legacy.get().is_none());
        let live = event.message(true).unwrap();
        assert!(event.legacy.get().is_none());
        assert_eq!(live.as_ptr(), event.message(true).unwrap().as_ptr());
        let legacy = event.message(false).unwrap();
        assert_eq!(legacy.as_ptr(), event.message(false).unwrap().as_ptr());
        assert!(live.contains("\"device\"") && !legacy.contains("\"device\""));
    }

    #[test]
    fn settings_routes_open_only_for_the_exact_app_key() {
        assert!(key_matches(Some("k3y"), Some("k3y")));
        assert!(!key_matches(Some("k3y"), Some("k3")));
        assert!(!key_matches(Some("k3y"), Some("k3yy")));
        assert!(!key_matches(Some("k3y"), Some("")));
        assert!(!key_matches(Some("k3y"), None));
        assert!(!key_matches(None, Some("k3y")), "a server without an app has no key to match");
        assert!(!key_matches(None, None));
        assert!(!key_matches(Some(""), Some("")));
    }
}
