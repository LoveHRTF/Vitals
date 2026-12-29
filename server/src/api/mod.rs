//! axum 服务：REST + WS + 内嵌 SPA + Prometheus。DESIGN §3/§5。

pub mod routes;

use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use tokio::sync::broadcast;
use axum::response::IntoResponse;

use crate::alerts::Alerts;
use crate::collectors::{CollectorSet, PowerManager};
use crate::config::Config;
use crate::store::{Db, Ring};
use crate::types::{AlertEvent, Frame, Snapshot};

pub struct AppState {
    pub config: RwLock<Config>,
    pub db: Arc<Db>,
    pub ring: Arc<Ring>,
    pub collectors: Mutex<CollectorSet>,
    pub power: Arc<Mutex<crate::collectors::PowerState>>,
    /// powermetrics 即时重试信号（sudoers 装好后 poke）
    pub power_wake: Arc<tokio::sync::Notify>,
    pub tx: broadcast::Sender<Frame>,
    pub alerts_tx: broadcast::Sender<AlertEvent>,
    pub alerts: Arc<Alerts>,
    pub started_ms: i64,
    pub mdns: Mutex<Option<crate::mdns::MdnsHandle>>,
    pub device: crate::types::DeviceInfo,
    pub last_snapshot: Mutex<Snapshot>,
    /// serve 模式下 /api/v1/hub/* 的代理目标（None → http://127.0.0.1:8788）
    pub hub_url: Mutex<Option<String>>,
}

impl AppState {
    pub fn snapshot(&self) -> Snapshot {
        self.last_snapshot.lock().unwrap().clone()
    }
}

/// 内嵌服务模式入口（Tauri App 进程内也走这里）
pub async fn serve(opts: crate::ServeOpts) -> anyhow::Result<()> {
    let mut config = Config::load();
    if opts.port != 0 {
        config.port = opts.port;
    }
    if opts.lan {
        config.lan_enabled = true;
    }
    if let Some(t) = opts.token {
        config.token = t;
    }
    config.save()?;

    let db_path = crate::app_support_dir()?.join("vitals.db");
    let db = Arc::new(Db::open(&db_path)?);
    let ring = Arc::new(Ring::new());
    let (tx, _) = broadcast::channel::<Frame>(64);
    let (alerts_tx, _) = broadcast::channel::<AlertEvent>(32);
    let alerts = Arc::new(Alerts::new(db.clone(), alerts_tx.clone(), config.thresholds.clone(), config.notify.clone(), config.alert_silence_until));
    let power_mgr = PowerManager::new();
    let power_wake = power_mgr.wake.clone();
    let power = power_mgr.spawn();
    let collectors = CollectorSet::new();
    let device = collectors.device.clone();

    let state = Arc::new(AppState {
        config: RwLock::new(config.clone()),
        db: db.clone(),
        ring: ring.clone(),
        collectors: Mutex::new(collectors),
        power: power.clone(),
        power_wake,
        tx: tx.clone(),
        alerts_tx: alerts_tx.clone(),
        alerts: alerts.clone(),
        started_ms: chrono::Utc::now().timestamp_millis(),
        mdns: Mutex::new(None),
        device: device.clone(),
        last_snapshot: Mutex::new(Snapshot::default()),
        hub_url: Mutex::new(opts.hub_url.clone()),
    });

    // 重启自动注释（ROADMAP 功能 #10）：uptime < 1h → 写一条 kind=service 注释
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

    // ---- tick loop：1Hz 采集 → ring/db/broadcast/alerts ----
    {
        let st = state.clone();
        tokio::spawn(async move {
            let mut last = Instant::now();
            let mut compaction_at = Instant::now();
            // 首帧立即采一次（拿到非零 per-core 需要第二轮差分，第一帧 util=0 属正常）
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
                    ts: iso.clone(),
                    ts_ms: now_ms,
                    device: st.device.clone(),
                    cpu: parts.cpu.clone(),
                    gpu: parts.gpu.clone(),
                    ane: parts.ane.clone(),
                    mem: parts.mem.clone(),
                    disk: parts.disk.clone(),
                    net: parts.net.clone(),
                    battery: parts.battery.clone(),
                    fans: parts.fans.clone(),
                    temps: parts.temps.clone(),
                    selfmon: parts.selfmon.clone(),
                    collectors: parts.collectors.clone(),
                    thermal: parts.thermal.clone(),
                    ssds: parts.ssds.clone(),
                    processes: parts.processes.clone(),
                    wifi: parts.wifi.clone(),
                    tcp_established: parts.tcp,
                    history: None,
                };
                let frame = Frame::from_snapshot(&snap);
                st.ring.push(frame.clone());
                let _ = st.db.insert_sample(now_s, &frame);
                let _alerts = st.alerts.evaluate(&frame);
                let _ = st.tx.send(frame);
                *st.last_snapshot.lock().unwrap() = snap;

                // 每小时 compaction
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

                tokio::time::sleep(tokio::time::Duration::from_millis(1000)).await;
            }
        });
    }

    // ---- LAN 开关 → mDNS ----
    {
        let st = state.clone();
        tokio::spawn(async move {
            let mut last: Option<(bool, u16)> = None;
            loop {
                let cur = {
                    let cfg = st.config.read().unwrap();
                    (cfg.lan_enabled, cfg.port)
                };
                if last != Some(cur) {
                    let (lan, port) = cur;
                    last = Some(cur);
                    let mut h = st.mdns.lock().unwrap();
                    *h = if lan {
                        let port = st.config.read().unwrap().port;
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

    // ---- HTTP listener 生命周期：LAN/端口变化时重建 bind（DESIGN §5）----
    let app = routes::router(state.clone());
    let st2 = state.clone();
    let bind_override = opts.bind.clone();
    tokio::spawn(async move {
        use std::net::SocketAddr;
        let mut serve_handle: Option<tokio::task::JoinHandle<()>> = None;
        let mut last: Option<(bool, u16)> = None;
        loop {
            let (lan, port) = {
                let c = st2.config.read().unwrap();
                (c.lan_enabled, c.port)
            };
            if last != Some((lan, port)) || serve_handle.is_none() {
                if let Some(h) = serve_handle.take() {
                    h.abort();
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
                        let addr = listener.local_addr().unwrap_or_else(|_| "???".parse().unwrap());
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
                        // 不更新 last / serve_handle 保持 None → 睡 1s 重试（端口被占时等待而非永久放弃）
                        tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
                        continue;
                    }
                }
                last = Some((lan, port));
            }
            tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
        }
    });

    // 保持主任务存活直到进程退出
    tokio::signal::ctrl_c().await.ok();
    Ok(())
}

/// hub 模式下复用的状态（见 hub.rs）——这里只放 serve 用到的公共件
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
            // index.html 必须 no-store：否则 WKWebView 缓存旧 html → 引用旧哈希 JS →
            // 重启 app 后 webview 仍跑旧前端（之前磁盘单位固定 MB/s 就是这么来的）。
            // 带哈希的 js/css 文件名随内容变，可长缓存。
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