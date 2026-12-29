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

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct NotifyChannels {
    /// 通用 webhook（POST JSON {title, message, level}）
    #[serde(default)]
    pub webhook: String,
    /// Bark App（https://api.day.app/<key>/<title>/<body>）
    #[serde(default)]
    pub bark: String,
    /// ntfy.sh topic（POST https://ntfy.sh/<topic>）
    #[serde(default)]
    pub ntfy: String,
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
    /// 隐藏的主界面卡片（R2.1 Feature #2）
    #[serde(default)]
    pub hidden_cards: Vec<String>,
    /// 卡片顺序（缺省按内置顺序；名字集合与 hidden_cards 同域）
    #[serde(default)]
    pub card_order: Vec<String>,
    /// 卡片大小档位（用户反馈 2026-12-29：右下角拖拽调整；0=小 1=大(2列) 2=特大(2列×2倍高)）
    /// 缺省空 → 前端按内置默认（cpu/mem/gpu=1）
    #[serde(default)]
    pub card_sizes: std::collections::HashMap<String, u8>,
    /// 告警通知渠道（R2.3 Feature #6）
    #[serde(default)]
    pub notify: NotifyChannels,
    /// 告警静默截止 epoch 秒（0=不静默；R2.3 追加 C）
    #[serde(default)]
    pub alert_silence_until: i64,
    /// 自定义序列卡（R2.3 元功能：series picker，值如 "cpu.load1"）
    #[serde(default)]
    pub custom_series: Vec<String>,
    /// 顶栏时间控件（Live 徽章 + 预设 + 自定义区间）默认开（用户反馈 2026-12-29：
    /// "选择时间段的没让我默认关掉"）；设置里可关。
    #[serde(default = "default_true")]
    pub toolbar_time_controls: bool,
    /// 菜单栏托盘读数（"CPU 42% · MEM 18G" 文字）默认关，设置里开（用户反馈 2026-12-29）
    #[serde(default)]
    pub tray_readout: bool,
    /// 日志最大保留天数（用户反馈 2026-12-29 补15）：默认 7 天，更早的采样删掉
    #[serde(default = "default_retention_days")]
    pub log_retention_days: u32,
    /// CPU 卡显示模式（补17）：total（总利用率）/ type（分核心类型 P/E/S）/ core（逐核心独立）
    #[serde(default = "default_cpu_mode")]
    pub cpu_display_mode: String,
}

fn default_cpu_mode() -> String {
    "total".to_string()
}

fn default_retention_days() -> u32 {
    7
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
            hidden_cards: Vec::new(),
            card_order: Vec::new(),
            card_sizes: std::collections::HashMap::new(),
            notify: NotifyChannels::default(),
            alert_silence_until: 0,
            custom_series: Vec::new(),
            toolbar_time_controls: true,
            tray_readout: false,
            log_retention_days: default_retention_days(),
            cpu_display_mode: default_cpu_mode(),
        }
    }
}

fn default_true() -> bool {
    true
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