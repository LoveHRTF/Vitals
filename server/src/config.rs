//! 配置：端口/LAN/token/卡片布局/保留时长。旧 config.json 里的告警字段（thresholds/notify/…）加载时被忽略，下次保存即消失。持久化 {app_support}/config.json（0600）。
//! token 首次启动随机生成。Keychain 镜像为 best-effort（headless/SSH 下 keychain 可能锁，文件兜底）。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    En,
    Zh,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    #[serde(default)]
    pub language: Language,
    pub port: u16,
    pub lan_enabled: bool,
    pub token: String,
    pub powermetrics_enabled: bool,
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
    /// 自定义序列卡（R2.3 元功能：series picker，值如 "cpu.load1"）
    #[serde(default)]
    pub custom_series: Vec<String>,
    /// 已废弃（2026-12-30：设置里的开关删掉了，时间控件始终显示）。留着只为旧 config.json 还能读。
    #[serde(default = "default_true")]
    pub toolbar_time_controls: bool,
    /// 菜单栏托盘读数（"CPU 42% · MEM 18G" 文字）默认关，设置里开（用户反馈 2026-12-29）
    #[serde(default)]
    pub tray_readout: bool,
    /// 点菜单栏图标时弹出状态面板（iStat 式：所有卡片排成一列），默认关——关着时点图标仍是“打开 / 退出”菜单
    #[serde(default)]
    pub tray_popover: bool,
    /// 日志最大保留天数（用户反馈 2026-12-29 补15）：默认 7 天，更早的采样删掉
    #[serde(default = "default_retention_days")]
    pub log_retention_days: u32,
    /// CPU 卡显示模式（补17）：total（总利用率）/ type（分核心类型 P/E/S）/ core（逐核心独立）
    #[serde(default = "default_cpu_mode")]
    pub cpu_display_mode: String,
    /// 界面风格：见 [`THEMES`]。原生菜单"外观"里切换，前端按它套对应的样式表。
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 明暗模式：auto 跟随系统 / light / dark。设置页里是“跟随系统”开关 + 浅色 / 深色。
    /// 只有一种配色的颜色主题（pink）不受它影响。
    #[serde(default = "default_color_scheme")]
    pub color_scheme: String,
    /// Dock 里显不显示图标（默认显示）。关掉后 App 只在菜单栏，外观 / 语言菜单改从菜单栏图标的右键菜单进。
    #[serde(default = "default_true")]
    pub dock_icon: bool,
}

pub const COLOR_SCHEMES: [&str; 3] = ["auto", "light", "dark"];

fn default_color_scheme() -> String {
    COLOR_SCHEMES[0].to_string()
}

/// 界面风格，按设计语言命名（顺序 = 外观菜单里的顺序）：
/// classic 默认深色卡片 · metal 经典金属（OS X Lion）· frosted 毛玻璃（OS X Yosemite 之后）·
/// glass 液态玻璃（Liquid Glass）· skeuo 拟物（iOS 5 那一代）· web 现代 Web 控制台 · pink 樱花粉
pub const THEMES: [&str; 7] = ["classic", "metal", "frosted", "glass", "skeuo", "web", "pink"];

/// 把配置或 API 里的风格名规整成 [`THEMES`] 里的写法；早先按系统版本起的名字仍然认。
pub fn canonical_theme(name: &str) -> Option<&'static str> {
    let name = match name {
        "aqua" => "metal",
        "macos27" => "glass",
        "ios5" => "skeuo",
        other => other,
    };
    THEMES.iter().copied().find(|t| *t == name)
}

fn default_theme() -> String {
    THEMES[0].to_string()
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
            autostart: false,
            hidden_cards: Vec::new(),
            card_order: Vec::new(),
            card_sizes: std::collections::HashMap::new(),
            custom_series: Vec::new(),
            language: Language::En,
            toolbar_time_controls: true,
            tray_readout: false,
            tray_popover: false,
            log_retention_days: default_retention_days(),
            cpu_display_mode: default_cpu_mode(),
            theme: default_theme(),
            color_scheme: default_color_scheme(),
            dock_icon: true,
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
                c.theme = canonical_theme(&c.theme).map(str::to_string).unwrap_or_else(default_theme);
                return c;
            }
        }
        let c = Config::default();
        let _ = c.save();
        c
    }

    pub fn save(&self) -> anyhow::Result<()> {
        // 先写临时文件再改名：App 的托盘线程和菜单每次请求前都会读这个文件，
        // 直接覆盖写的话它可能读到写了一半的内容，解析失败后 load() 会用默认值把整份配置盖掉。
        static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SAVING.lock().unwrap_or_else(|e| e.into_inner());
        let path = Self::path();
        let tmp = path.with_extension("json.tmp");
        let s = serde_json::to_string_pretty(self)?;
        std::fs::write(&tmp, s)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&tmp, &path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_defaults_to_classic_for_configs_written_before_themes() {
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("theme");
        let cfg: Config = serde_json::from_value(old).unwrap();
        assert_eq!(cfg.theme, "classic");
        assert!(THEMES.contains(&cfg.theme.as_str()));
    }

    #[test]
    fn older_configs_follow_the_system_appearance_and_keep_the_dock_icon() {
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("color_scheme");
        old.as_object_mut().unwrap().remove("dock_icon");
        let cfg: Config = serde_json::from_value(old).unwrap();
        assert_eq!(cfg.color_scheme, "auto");
        assert!(cfg.dock_icon);
    }

    #[test]
    fn themes_named_after_os_versions_still_resolve() {
        assert_eq!(canonical_theme("aqua"), Some("metal"));
        assert_eq!(canonical_theme("macos27"), Some("glass"));
        assert_eq!(canonical_theme("pink"), Some("pink"));
        assert_eq!(canonical_theme("skeuo"), Some("skeuo"));
        assert_eq!(canonical_theme("ios5"), Some("skeuo"));
        assert_eq!(canonical_theme("windows-xp"), None);
    }
}
