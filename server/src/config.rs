//! 配置：端口/LAN/token/阈值/powermetrics 开关。持久化 {app_support}/config.json（0600）。
//! token 首次启动随机生成。Keychain 镜像为 best-effort（headless/SSH 下 keychain 可能锁，文件兜底）。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Thresholds {
    /// CPU 温度 critical 阈值（°C），warn = 阈值 - 10
    pub temp_c: f64,
    /// package 功耗（CPU+GPU+ANE）critical 阈值（W），warn = 0.8×
    pub package_w: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Self { temp_c: 95.0, package_w: 150.0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub lan_enabled: bool,
    pub token: String,
    pub powermetrics_enabled: bool,
    pub thresholds: Thresholds,
    ///  informational：LaunchAgent 是否已装（真正状态看 launchctl）
    pub autostart: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 8787,
            lan_enabled: false,
            token: gen_token(),
            powermetrics_enabled: true,
            thresholds: Thresholds::default(),
            autostart: false,
        }
    }
}

fn gen_token() -> String {
    use rand::{RngCore, rngs::OsRng};
    let mut b = [0u8; 12];
    OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

impl Config {
    pub fn path() -> PathBuf {
        crate::app_support_dir().unwrap_or_else(|_| PathBuf::from(".")).join("config.json")
    }

    pub fn load() -> Self {
        let path = Self::path();
        if let Ok(s) = std::fs::read_to_string(&path) {
            if let Ok(mut c) = serde_json::from_str::<Config>(&s) {
                if c.token.is_empty() {
                    c.token = gen_token();
                }
                return c;
            }
        }
        let c = Config::default();
        let _ = c.save();
        c
    }

    pub fn save(&self) -> anyhow::Result<()> {
        let path = Self::path();
        let s = serde_json::to_string_pretty(self)?;
        std::fs::write(&path, s)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}