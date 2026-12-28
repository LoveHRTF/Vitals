//! vitalsd — Vitals 采集核心 + axum 服务。
//! 同一二进制三副面孔：
//!   - 默认 `vitalsd` / `vitalsd --serve`：内嵌服务（Tauri App 进程内也用这条）
//!   - `vitalsd --hub`：多 Mac 聚合 hub
//!   - `vitalsd --agent <url>`：headless agent，向 hub 推快照
//!   - `vitalsd --install-service` / `--uninstall-service`：LaunchAgent 管理

/// 构建标识（编译时 VITALS_BUILD_ID 注入；About 页显示，用于确认跑的是哪个 bundle）
pub const BUILD_ID: &str = match option_env!("VITALS_BUILD_ID") {
    Some(v) => v,
    None => "dev",
};

pub mod alerts;
pub mod api;
pub mod collectors;
pub mod config;
pub mod ffi;
pub mod hub;
pub mod mdns;
pub mod seed;
pub mod service;
pub mod store;
pub mod types;

use std::sync::Arc;

pub use config::Config;

/// 内嵌服务模式选项（Tauri shell 直接调 run_serve）
#[derive(Clone, Debug)]
pub struct ServeOpts {
    pub port: u16,
    pub lan: bool,
    pub bind: Option<String>,
    pub token: Option<String>,
    pub hub_url: Option<String>,
}

impl Default for ServeOpts {
    fn default() -> Self {
        Self { port: 8787, lan: false, bind: None, token: None, hub_url: None }
    }
}

/// 启动内嵌服务（采集 + API + SPA + WS），阻塞直到出错或 ctrl-c。
pub fn run_serve(opts: ServeOpts) -> anyhow::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    rt.block_on(async move { api::serve(opts).await })
}

/// hub 模式
pub fn run_hub(port: u16) -> anyhow::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async move { hub::serve_hub(port).await })
}

/// agent 模式
pub fn run_agent(url: String, token: Option<String>, host_id: Option<String>, port: u16) -> anyhow::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async move { hub::run_agent(url, token, host_id, port).await })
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