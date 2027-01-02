//! vitalsd: the Vitals collectors and HTTP server. The Tauri app runs it in-process through [`run_serve`].

/// Shown on the About page, to tell which bundle is running.
pub const BUILD_ID: &str = match option_env!("VITALS_BUILD_ID") {
    Some(v) => v,
    None => "dev",
};

pub mod api;
pub mod collectors;
pub mod config;
pub mod ffi;
pub mod mdns;
pub mod seed;
pub mod service;
pub mod store;
pub mod types;


pub use config::Config;

#[derive(Clone, Debug)]
pub struct ServeOpts {
    pub port: u16,
    pub lan: bool,
    pub bind: Option<String>,
    pub token: Option<String>,
    /// Loopback requests need a token too (see `AppState::require_token`).
    pub require_token: bool,
    /// See `AppState::app_key`.
    pub app_key: Option<String>,
    /// The embedded menu bar can read status without repeatedly serializing the whole dashboard.
    pub on_state: Option<fn(std::sync::Weak<api::AppState>)>,
}

impl Default for ServeOpts {
    fn default() -> Self {
        Self { port: 8787, lan: false, bind: None, token: None, require_token: false, app_key: None, on_state: None }
    }
}

/// Blocks until the server fails or Ctrl-C.
pub fn run_serve(opts: ServeOpts) -> anyhow::Result<()> {
    // One sampler and a small set of HTTP clients share this runtime. Avoid a
    // separate worker and allocator cache per CPU on high-core-count Macs.
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get().min(4));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .enable_all()
        .build()?;
    rt.block_on(async move { api::serve(opts).await })
}

pub fn app_support_dir() -> anyhow::Result<std::path::PathBuf> {
    if let Ok(h) = std::env::var("VITALS_HOME") {
        let p = std::path::PathBuf::from(h);
        std::fs::create_dir_all(&p)?;
        return Ok(p);
    }
    let home = std::env::var("HOME")?;
    let p = std::path::PathBuf::from(home).join("Library/Application Support/Vitals");
    std::fs::create_dir_all(&p)?;
    Ok(p)
}