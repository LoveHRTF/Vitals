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
    /// 旧版只有这一个 token。现在是 [`Config::tokens`] 第一条的镜像（没有 token 时为空），
    /// 只为旧版程序还能读这份文件；鉴权不看它。
    #[serde(default)]
    pub token: String,
    /// 访问 token：别的设备打开网页时在登录页输入其中任意一个。可以有多个（一台设备一个），
    /// 各自单独轮换、删除。一个都没有时，远程设备无法登录。
    #[serde(default)]
    pub tokens: Vec<AccessToken>,
    pub powermetrics_enabled: bool,
    ///  informational：LaunchAgent 是否已装（真正状态看 launchctl）
    pub autostart: bool,
    /// 隐藏的主界面卡片（R2.1 Feature #2）
    #[serde(default)]
    pub hidden_cards: Vec<String>,
    /// 卡片顺序（缺省按内置顺序；名字集合与 hidden_cards 同域）
    #[serde(default)]
    pub card_order: Vec<String>,
    /// Panel card order and hidden cards (menu bar panel). Missing in a config file written before
    /// the panel had its own list: `load` then copies the main window's lists once, so the panel
    /// keeps showing what it showed (see `adopt_panel_lists`).
    #[serde(default)]
    pub panel_order: Option<Vec<String>>,
    #[serde(default)]
    pub panel_hidden: Option<Vec<String>>,
    /// Floating window (the compact always-on-top view) card order and hidden cards. A card named in
    /// neither list is new to this surface and takes the front end's default (power, frequency,
    /// temperature and CPU are shown, the rest hidden).
    #[serde(default)]
    pub gauge_order: Vec<String>,
    #[serde(default)]
    pub gauge_hidden: Vec<String>,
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

/// 一个访问 token
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AccessToken {
    /// 稳定的标识：轮换后不变，接口按它指定是哪一个
    pub id: String,
    /// 给人看的名字（“iPhone”“客厅的 iPad”）
    pub name: String,
    /// 密钥本身：32 个随机字节（256 位）的 base64url 编码，43 个字符
    pub token: String,
    /// 生成 / 上次轮换的时间（Unix 秒）
    pub created: i64,
}

impl AccessToken {
    pub fn new(name: &str) -> Self {
        Self { id: new_token_id(), name: clean_token_name(name), token: generate_token(), created: now_s() }
    }
}

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 名字只留可见字符，最多 40 个；空的给个默认名
/// Card id lists from the front end: bounded, plain ids only, no duplicates.
pub fn clean_card_ids(ids: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    ids.into_iter()
        .filter(|id| !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
        .filter(|id| seen.insert(id.clone()))
        .take(256)
        .collect()
}

pub fn clean_token_name(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    let name = name.trim();
    if name.is_empty() { "Token".to_string() } else { name.to_string() }
}

fn new_token_id() -> String {
    use rand::{rngs::OsRng, RngCore};
    let mut b = [0u8; 6];
    OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

/// 生成一个新密钥：操作系统的随机源取 32 字节（256 位熵），base64 编码。
/// 用的是 base64 的 URL 安全字母表（RFC 4648 §5，`-` `_` 代替 `+` `/`，不带 `=`）：
/// token 会出现在 `?token=` 链接里，标准字母表的 `+ / =` 在地址里要转义，容易被粘贴坏。
pub fn generate_token() -> String {
    use rand::{rngs::OsRng, RngCore};
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    base64url(&b)
}

/// base64（URL 安全字母表，不补 `=`）
pub fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

/// 比较两个密钥，用时不随“前面对了几个字符”变化
fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= (*a.get(i).unwrap_or(&0) ^ *b.get(i).unwrap_or(&0)) as usize;
    }
    diff == 0
}

pub const COLOR_SCHEMES: [&str; 3] = ["auto", "light", "dark"];

fn default_color_scheme() -> String {
    COLOR_SCHEMES[0].to_string()
}

/// 界面风格，按设计语言命名（顺序 = 外观菜单里的顺序）：
/// classic 默认深色卡片 · metal 经典金属（OS X Lion）· frosted 毛玻璃（OS X Yosemite 之后）·
/// glass 液态玻璃（Liquid Glass）· skeuo 拟物（iOS 5 那一代）· pink 樱花粉
pub const THEMES: [&str; 6] = ["classic", "metal", "frosted", "glass", "skeuo", "pink"];

/// 把配置或 API 里的风格名规整成 [`THEMES`] 里的写法；早先按系统版本起的名字仍然认。
pub fn canonical_theme(name: &str) -> Option<&'static str> {
    let name = match name {
        "aqua" => "metal",
        "macos27" => "glass",
        "ios5" => "skeuo",
        // “现代 Web”风格 2026-12-30 删掉了：存着它的配置回到默认风格
        "web" => "classic",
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
            token: String::new(),
            tokens: vec![AccessToken::new("Default")],
            powermetrics_enabled: true,
            autostart: false,
            hidden_cards: Vec::new(),
            card_order: Vec::new(),
            panel_order: Some(Vec::new()),
            panel_hidden: Some(Vec::new()),
            gauge_order: Vec::new(),
            gauge_hidden: Vec::new(),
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


impl Config {
    pub fn path() -> PathBuf {
        crate::app_support_dir().unwrap_or_else(|_| PathBuf::from(".")).join("config.json")
    }

    pub fn load() -> Self {
        let path = Self::path();
        if let Ok(s) = std::fs::read_to_string(&path) {
            if let Ok(mut c) = serde_json::from_str::<Config>(&s) {
                c.adopt_legacy_token();
                c.adopt_panel_lists();
                c.theme = canonical_theme(&c.theme).map(str::to_string).unwrap_or_else(default_theme);
                return c;
            }
        }
        let c = Config::default();
        let _ = c.save();
        c
    }

    /// 旧配置只有一个 `token`：原样收进列表（已经发出去的链接继续能用，要换的话在设置里轮换）。
    /// 列表里已经有东西、或者旧字段是空的（用户把 token 全删了）就不动。
    fn adopt_legacy_token(&mut self) {
        if self.tokens.is_empty() && !self.token.is_empty() {
            self.tokens.push(AccessToken { id: new_token_id(), name: "Default".to_string(), token: self.token.clone(), created: now_s() });
        }
    }

    /// A config written before the panel had its own card list: the panel used to follow the main
    /// window, so it starts from a copy of the main window's lists. The panel shows every disk in one
    /// card (`disks`), so the per-disk ids fold into that; a disk hidden on the dashboard does not
    /// hide the whole card.
    fn adopt_panel_lists(&mut self) {
        if self.panel_order.is_some() || self.panel_hidden.is_some() {
            self.panel_order.get_or_insert_with(Vec::new);
            self.panel_hidden.get_or_insert_with(Vec::new);
            return;
        }
        let is_disk = |id: &str| id == "disk" || id.starts_with("disk-");
        let mut order: Vec<String> = Vec::new();
        for id in &self.card_order {
            let id = if is_disk(id) { "disks".to_string() } else { id.clone() };
            if !order.contains(&id) {
                order.push(id);
            }
        }
        self.panel_hidden = Some(self.hidden_cards.iter().filter(|id| !is_disk(id)).cloned().collect());
        self.panel_order = Some(order);
    }

    /// 出示的密钥是哪一个 token 的。每一个都比一遍，不因为前面的对上了就提前返回。
    pub fn token_matching(&self, presented: &str) -> Option<&AccessToken> {
        let mut found = None;
        for t in &self.tokens {
            if !t.token.is_empty() && same_secret(&t.token, presented) {
                found = Some(t);
            }
        }
        found
    }

    pub fn add_token(&mut self, name: &str) -> AccessToken {
        let token = AccessToken::new(name);
        self.tokens.push(token.clone());
        token
    }

    /// 轮换：同一个 token 换一个新密钥，旧密钥立即失效
    pub fn rotate_token(&mut self, id: &str) -> Option<AccessToken> {
        let token = self.tokens.iter_mut().find(|t| t.id == id)?;
        token.token = generate_token();
        token.created = now_s();
        Some(token.clone())
    }

    pub fn remove_token(&mut self, id: &str) -> bool {
        let before = self.tokens.len();
        self.tokens.retain(|t| t.id != id);
        self.tokens.len() != before
    }

    /// 命令行 `--token-value` 指定的密钥：放在名为 "Command line" 的那一条上
    pub fn set_command_line_token(&mut self, secret: &str) {
        const NAME: &str = "Command line";
        match self.tokens.iter_mut().find(|t| t.name == NAME) {
            Some(t) => t.token = secret.to_string(),
            None => self.tokens.push(AccessToken { id: new_token_id(), name: NAME.to_string(), token: secret.to_string(), created: now_s() }),
        }
    }

    pub fn save(&self) -> anyhow::Result<()> {
        // 先写临时文件再改名：App 的托盘线程和菜单每次请求前都会读这个文件，
        // 直接覆盖写的话它可能读到写了一半的内容，解析失败后 load() 会用默认值把整份配置盖掉。
        static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SAVING.lock().unwrap_or_else(|e| e.into_inner());
        let path = Self::path();
        let tmp = path.with_extension("json.tmp");
        // 旧字段跟着第一条走
        let mut copy = self.clone();
        copy.token = copy.tokens.first().map(|t| t.token.clone()).unwrap_or_default();
        let s = serde_json::to_string_pretty(&copy)?;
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
    fn generated_tokens_are_256_bit_base64url() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 43, "32 bytes are 43 base64 characters without padding");
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'), "{a}");
        assert_ne!(a, b);
        // RFC 4648 的测试向量（URL 安全字母表，不补 =）
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64url(&[0xfb, 0xff, 0xfe]), "-__-");
    }

    #[test]
    fn several_tokens_work_side_by_side_and_rotate_independently() {
        let mut cfg = Config::default();
        assert_eq!(cfg.tokens.len(), 1, "a fresh config has one token");
        let first = cfg.tokens[0].clone();
        let phone = cfg.add_token("  iPhone\n ");
        assert_eq!(phone.name, "iPhone");
        assert_eq!(cfg.token_matching(&first.token).map(|t| t.id.as_str()), Some(first.id.as_str()));
        assert_eq!(cfg.token_matching(&phone.token).map(|t| t.id.as_str()), Some(phone.id.as_str()));
        assert!(cfg.token_matching("").is_none());
        assert!(cfg.token_matching(&phone.token[..42]).is_none());

        let rotated = cfg.rotate_token(&phone.id).unwrap();
        assert_eq!(rotated.id, phone.id);
        assert_ne!(rotated.token, phone.token);
        assert!(cfg.token_matching(&phone.token).is_none(), "the old secret stops working");
        assert!(cfg.token_matching(&rotated.token).is_some());
        assert!(cfg.token_matching(&first.token).is_some(), "other tokens are untouched");

        assert!(cfg.remove_token(&first.id));
        assert!(!cfg.remove_token(&first.id));
        assert!(cfg.token_matching(&first.token).is_none());
        assert!(cfg.rotate_token("nope").is_none());
    }

    #[test]
    fn the_single_token_of_an_older_config_keeps_working() {
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("tokens");
        old["token"] = serde_json::json!("363140d5f1bfb21e601fb2ec");
        let mut cfg: Config = serde_json::from_value(old).unwrap();
        cfg.adopt_legacy_token();
        assert_eq!(cfg.tokens.len(), 1);
        assert!(cfg.token_matching("363140d5f1bfb21e601fb2ec").is_some());
        // 用户把 token 全删了：不会因为旧字段又冒出一个来
        cfg.tokens.clear();
        cfg.token.clear();
        cfg.adopt_legacy_token();
        assert!(cfg.tokens.is_empty());
        assert!(cfg.token_matching("").is_none(), "no tokens means nobody can sign in, not everybody");
    }

    #[test]
    fn card_id_lists_are_bounded_and_deduplicated() {
        let cleaned = clean_card_ids(vec!["cpu".into(), "disk-disk4".into(), "custom-cpu.load1".into(), "cpu".into(), "".into(), "<script>".into(), "a b".into()]);
        assert_eq!(cleaned, ["cpu", "disk-disk4", "custom-cpu.load1"]);
        assert_eq!(clean_card_ids((0..400).map(|i| format!("c{i}")).collect()).len(), 256);
        assert!(clean_card_ids(vec!["x".repeat(81)]).is_empty());
        let config = Config::default();
        assert_eq!((config.panel_order, config.panel_hidden), (Some(vec![]), Some(vec![])));
        assert!(config.gauge_order.is_empty() && config.gauge_hidden.is_empty());
    }

    #[test]
    fn panel_starts_from_the_main_window_lists_once() {
        // A config file from before the panel had its own list
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("panel_order");
        old.as_object_mut().unwrap().remove("panel_hidden");
        old["card_order"] = serde_json::json!(["mem", "disk-disk3", "cpu", "disk-disk7", "net"]);
        old["hidden_cards"] = serde_json::json!(["gpu", "disk-disk7"]);
        let mut cfg: Config = serde_json::from_value(old).unwrap();
        assert_eq!(cfg.panel_order, None);
        cfg.adopt_panel_lists();
        assert_eq!(cfg.panel_order.as_deref().unwrap(), ["mem", "disks", "cpu", "net"]);
        assert_eq!(cfg.panel_hidden.as_deref().unwrap(), ["gpu"]);
        // After that the two are independent: a later change to the main window is not copied again
        cfg.card_order = vec!["net".into(), "cpu".into()];
        cfg.hidden_cards.clear();
        cfg.adopt_panel_lists();
        assert_eq!(cfg.panel_order.as_deref().unwrap(), ["mem", "disks", "cpu", "net"]);
        assert_eq!(cfg.panel_hidden.as_deref().unwrap(), ["gpu"]);
        // A fresh install is not a migration: its panel list is its own from the start
        let mut fresh = Config::default();
        fresh.card_order = vec!["net".into()];
        fresh.adopt_panel_lists();
        assert!(fresh.panel_order.unwrap().is_empty());
    }

    #[test]
    fn themes_named_after_os_versions_still_resolve() {
        assert_eq!(canonical_theme("aqua"), Some("metal"));
        assert_eq!(canonical_theme("macos27"), Some("glass"));
        assert_eq!(canonical_theme("pink"), Some("pink"));
        assert_eq!(canonical_theme("skeuo"), Some("skeuo"));
        assert_eq!(canonical_theme("ios5"), Some("skeuo"));
        assert_eq!(canonical_theme("web"), Some("classic"));
        assert_eq!(canonical_theme("windows-xp"), None);
    }
}
