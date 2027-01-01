//! Settings, persisted to `{app_support}/config.json`. Fields that no longer exist (the old alert
//! settings) are ignored on load and disappear on the next save.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    En,
    Es,
    Fr,
    Ja,
    Ko,
    Zh,
    #[serde(rename = "zh-Hant")]
    ZhHant,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    #[serde(default)]
    pub language: Language,
    pub port: u16,
    pub lan_enabled: bool,
    /// Deprecated: mirrors the first entry of [`Config::tokens`] (empty when there is none) so that
    /// older versions can still read the file. Not used for auth.
    #[serde(default)]
    pub token: String,
    /// Access tokens: a remote device signs in with any one of them. Each can be removed
    /// on its own. With none, no remote device can sign in.
    #[serde(default)]
    pub tokens: Vec<AccessToken>,
    pub powermetrics_enabled: bool,
    /// Informational only; launchctl holds the real state.
    pub autostart: bool,
    /// Cards hidden in the main window.
    #[serde(default)]
    pub hidden_cards: Vec<String>,
    /// Main-window card order; empty means the built-in order.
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
    /// Size step per card: 0 = small, 1 = large (2 columns), 2 = extra large (2 columns, double height).
    /// A card with no entry takes the front end's default.
    #[serde(default)]
    pub card_sizes: std::collections::HashMap<String, u8>,
    /// Custom series cards; each value is a series name such as "cpu.load1".
    #[serde(default)]
    pub custom_series: Vec<String>,
    /// Deprecated: kept so old config files still load.
    #[serde(default = "default_true")]
    pub toolbar_time_controls: bool,
    /// Show a text readout ("CPU 42% · MEM 18G") in the menu bar.
    #[serde(default)]
    pub tray_readout: bool,
    /// Clicking the menu bar icon opens the status panel instead of the Open / Quit menu.
    #[serde(default)]
    pub tray_popover: bool,
    /// Seconds between two samples: one of [`SAMPLE_INTERVALS`].
    #[serde(default = "default_sample_interval", deserialize_with = "sample_interval_from")]
    pub sample_interval_s: u32,
    /// Samples older than this many days are deleted.
    #[serde(default = "default_retention_days")]
    pub log_retention_days: u32,
    /// `total` (overall utilisation), `type` (per core type) or `core` (per core).
    #[serde(default = "default_cpu_mode")]
    pub cpu_display_mode: String,
    /// One of [`THEMES`].
    #[serde(default = "default_theme")]
    pub theme: String,
    /// `auto` (follow the system), `light` or `dark`. A theme with a single palette (pink) ignores it.
    #[serde(default = "default_color_scheme")]
    pub color_scheme: String,
    /// Show the Dock icon. When off, the app lives in the menu bar only and the appearance and language
    /// menus move to the menu bar icon's right-click menu.
    #[serde(default = "default_true")]
    pub dock_icon: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AccessToken {
    /// The API addresses a token by it.
    pub id: String,
    pub name: String,
    /// The secret: 32 random bytes (256 bits), base64url, 43 characters.
    pub token: String,
    /// Unix seconds.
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

/// 32 bytes from the OS random source, base64url-encoded (RFC 4648 §5, no padding). The token appears
/// in `?token=` links, where the standard alphabet's `+ / =` need escaping and break when pasted.
pub fn generate_token() -> String {
    use rand::{rngs::OsRng, RngCore};
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    base64url(&b)
}

/// URL-safe alphabet, no `=` padding.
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

/// Constant-time comparison: the time does not depend on how many leading characters match.
pub(crate) fn same_secret(a: &str, b: &str) -> bool {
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

/// Themes, named after design languages: classic = default dark cards, metal = brushed metal (OS X Lion),
/// frosted = frosted glass (OS X Yosemite and later), glass = Liquid Glass, skeuo = skeuomorphic (iOS 5 era),
/// pink = cherry-blossom pink.
pub const THEMES: [&str; 6] = ["classic", "metal", "frosted", "glass", "skeuo", "pink"];

/// Maps a theme name from the config or the API to its [`THEMES`] spelling; names from earlier versions still resolve.
pub fn canonical_theme(name: &str) -> Option<&'static str> {
    let name = match name {
        "aqua" => "metal",
        "macos27" => "glass",
        "ios5" => "skeuo",
        // The "web" theme no longer exists; a config that stored it falls back to the default.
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

pub const SAMPLE_INTERVALS: [u32; 4] = [1, 2, 5, 10];

fn default_sample_interval() -> u32 {
    1
}

/// The allowed interval nearest to `secs`; a tie goes to the shorter one.
pub fn snap_sample_interval(secs: u32) -> u32 {
    SAMPLE_INTERVALS.into_iter().min_by_key(|s| s.abs_diff(secs)).unwrap()
}

// A hand-edited config file cannot set an interval the sampler does not support.
fn sample_interval_from<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    Ok(snap_sample_interval(u32::deserialize(d)?))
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
            // An access token exists only after the user generates one.
            tokens: Vec::new(),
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
            sample_interval_s: default_sample_interval(),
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

    /// An old config has a single `token`: move it into the list as is, so links already handed out keep
    /// working. Does nothing when the list is not empty, or when the old field is empty (the user removed every token).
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

    /// Returns the token the presented secret belongs to. Compares against every token, with no early return on a match.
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

    pub fn remove_token(&mut self, id: &str) -> bool {
        let before = self.tokens.len();
        self.tokens.retain(|t| t.id != id);
        self.tokens.len() != before
    }

    /// For the `--token-value` command-line option.
    pub fn set_command_line_token(&mut self, secret: &str) {
        const NAME: &str = "Command line";
        match self.tokens.iter_mut().find(|t| t.name == NAME) {
            Some(t) => t.token = secret.to_string(),
            None => self.tokens.push(AccessToken { id: new_token_id(), name: NAME.to_string(), token: secret.to_string(), created: now_s() }),
        }
    }

    pub fn save(&self) -> anyhow::Result<()> {
        // Write a temporary file, then rename. The app's tray thread and menus read this file before every
        // request; a reader that met a half-written file would fail to parse it, and `load()` would then
        // overwrite the whole config with defaults.
        static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SAVING.lock().unwrap_or_else(|e| e.into_inner());
        let path = Self::path();
        let tmp = path.with_extension("json.tmp");
        // The legacy field mirrors the first token.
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
    fn sample_interval_defaults_to_one_second_and_snaps_to_an_allowed_value() {
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("sample_interval_s");
        let cfg: Config = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(cfg.sample_interval_s, 1);
        for (given, kept) in [(0, 1), (1, 1), (2, 2), (3, 2), (4, 5), (5, 5), (7, 5), (8, 10), (10, 10), (3600, 10)] {
            assert_eq!(snap_sample_interval(given), kept, "{given}");
            old["sample_interval_s"] = given.into();
            assert_eq!(serde_json::from_value::<Config>(old.clone()).unwrap().sample_interval_s, kept);
        }
    }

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
        // RFC 4648 test vectors
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64url(&[0xfb, 0xff, 0xfe]), "-__-");
    }

    #[test]
    fn several_tokens_work_side_by_side() {
        let mut cfg = Config::default();
        assert!(cfg.tokens.is_empty(), "a fresh config has no token until the user generates one");
        let first = cfg.add_token("Mac mini");
        let phone = cfg.add_token("  iPhone\n ");
        assert_eq!(phone.name, "iPhone");
        assert_eq!(cfg.token_matching(&first.token).map(|t| t.id.as_str()), Some(first.id.as_str()));
        assert_eq!(cfg.token_matching(&phone.token).map(|t| t.id.as_str()), Some(phone.id.as_str()));
        assert!(cfg.token_matching("").is_none());
        assert!(cfg.token_matching(&phone.token[..42]).is_none());

        assert!(cfg.remove_token(&first.id));
        assert!(!cfg.remove_token(&first.id));
        assert!(cfg.token_matching(&first.token).is_none());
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
        // The user removed every token: the old field must not bring one back.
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
