//! Tauri shell for Vitals.app: main window, menu bar item, status panel and floating window.
//! The server is the same vitalsd axum instance, run in-process.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use vitalsd::config::Language;

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

static LAN_ON: AtomicBool = AtomicBool::new(false);
/// Set when the in-process server answers requests. Until then the main window shows the bundled splash page.
static SERVER_READY: AtomicBool = AtomicBool::new(false);
/// Why the server last failed to start (for example, the port is taken). Shown on the splash page.
static SERVER_ERROR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn server_port() -> u16 {
    vitalsd::Config::load().port
}

/// One random key per launch. The server opens its settings routes only to requests that carry it;
/// the app's own windows get it in their URL, so a browser page never has it.
fn app_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(vitalsd::config::generate_token)
}

/// Minimal HTTP client for the in-process server. Loopback requests need no token.
fn http(method: &str, path: &str, body: Option<&str>) -> Result<String, String> {
    let port = server_port();
    let mut stream = std::net::TcpStream::connect(format!("127.0.0.1:{}", port)).map_err(|e| e.to_string())?;
    let timeout = Some(std::time::Duration::from_secs(3));
    stream.set_read_timeout(timeout).map_err(|e| e.to_string())?;
    stream.set_write_timeout(timeout).map_err(|e| e.to_string())?;
    let mut req = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Vitals-App: {}\r\n", method, path, port, app_key());
    match body {
        Some(b) => {
            req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", b.len()));
        }
        None => req.push_str("Content-Length: 0\r\n"),
    }
    req.push_str("Connection: close\r\n\r\n");
    if let Some(b) = body {
        req.push_str(b);
    }
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    stream.flush().map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    let s = String::from_utf8_lossy(&buf).into_owned();
    let body = s.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or(s);
    Ok(body)
}

#[tauri::command]
fn get_config() -> Result<serde_json::Value, String> {
    let s = http("GET", "/api/v1/config", None)?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_config(patch: serde_json::Value) -> Result<serde_json::Value, String> {
    let s = http("POST", "/api/v1/config", Some(&patch.to_string()))?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_lan(enabled: bool) -> Result<serde_json::Value, String> {
    LAN_ON.store(enabled, Ordering::Relaxed);
    let patch = serde_json::json!({ "lan_enabled": enabled });
    set_config(patch)
}

#[tauri::command]
fn lan_state() -> bool {
    LAN_ON.load(Ordering::Relaxed)
}

#[tauri::command]
fn install_autostart(lan: bool) -> Result<(), String> {
    vitalsd::service::install(lan).map_err(|e| e.to_string())
}

#[tauri::command]
fn uninstall_autostart() -> Result<(), String> {
    vitalsd::service::uninstall().map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart_installed() -> bool {
    vitalsd::service::is_installed()
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// Same order as the language picker in Settings.
const LANGUAGES: [(Language, &str); 7] = [
    (Language::En, "English"), (Language::Es, "Español"), (Language::Fr, "Français"),
    (Language::Ja, "日本語"), (Language::Ko, "한국어"),
    (Language::Zh, "简体中文"), (Language::ZhHant, "繁體中文"),
];

type Labels = [&'static str; LANGUAGES.len()];

fn localized(lang: Language, labels: Labels) -> &'static str {
    labels[LANGUAGES.iter().position(|(l, _)| *l == lang).unwrap_or(0)]
}

const LANGUAGE: Labels = ["Language", "Idioma", "Langue", "言語", "언어", "语言", "語言"];
const APPEARANCE: Labels = ["Appearance", "Aspecto", "Apparence", "外観", "모양", "外观", "外觀"];
const OPEN: Labels = ["Open Vitals", "Abrir Vitals", "Ouvrir Vitals", "Vitals を開く", "Vitals 열기", "打开 Vitals", "打開 Vitals"];
const QUIT: Labels = ["Quit Vitals", "Salir de Vitals", "Quitter Vitals", "Vitals を終了", "Vitals 종료", "退出", "結束 Vitals"];

const THEMES: [(&str, Labels); 6] = [
    ("classic", ["Default", "Predeterminado", "Par défaut", "デフォルト", "기본", "默认", "預設"]),
    ("glass", ["Liquid Glass", "Cristal líquido", "Verre liquide", "リキッドガラス", "리퀴드 글라스", "液态玻璃", "液態玻璃"]),
    ("frosted", ["Frosted Glass", "Vidrio esmerilado", "Verre dépoli", "すりガラス", "반투명 유리", "毛玻璃", "霧面玻璃"]),
    ("skeuo", ["Skeuomorphic", "Esqueumorfismo", "Skeuomorphisme", "スキューモーフィズム", "스큐어모피즘", "拟物", "擬物"]),
    ("metal", ["Classic Metal", "Metal clásico", "Métal classique", "クラシックメタル", "클래식 메탈", "经典金属", "經典金屬"]),
    ("pink", ["Sakura Pink", "Rosa cerezo", "Rose sakura", "桜色", "벚꽃 분홍", "樱花粉", "櫻花粉"]),
];

/// Themes with a light palette only: the window is pinned to light.
const LIGHT_ONLY: [&str; 1] = ["pink"];

/// Current theme and colour scheme. A system appearance change repaints the title bar and swaps the Dock icon from these.
static WINDOW_THEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
static WINDOW_SCHEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// The title bar is transparent and shows the window background, so this colour must match each theme's top bar.
/// (dark, light). The default theme leaves the window background alone.
fn chrome_color(theme: &str) -> Option<((u8, u8, u8), (u8, u8, u8))> {
    match theme {
        "metal" => Some(((0x5e, 0x5e, 0x60), (0xe4, 0xe4, 0xe4))),
        "frosted" => Some(((0x26, 0x26, 0x28), (0xec, 0xec, 0xec))),
        "glass" => Some(((0x17, 0x17, 0x1a), (0xf2, 0xf2, 0xf7))),
        "skeuo" => Some(((0x3a, 0x3a, 0x3c), (0xb0, 0xbc, 0xcd))),
        "pink" => Some(((0xff, 0xe6, 0xef), (0xff, 0xe6, 0xef))),
        _ => None,
    }
}

/// Pins the window to light or dark, or lets it follow the system (None).
/// Pinning also changes prefers-color-scheme in the page, which keeps it in step with the page's data-scheme.
fn forced_appearance(theme: &str, scheme: &str) -> Option<tauri::Theme> {
    if LIGHT_ONLY.contains(&theme) {
        return Some(tauri::Theme::Light);
    }
    match scheme {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    }
}

fn apply_window_theme(window: &tauri::WebviewWindow, theme: &str, scheme: &str) {
    *WINDOW_THEME.lock().unwrap() = theme.to_string();
    *WINDOW_SCHEME.lock().unwrap() = scheme.to_string();
    let forced = forced_appearance(theme, scheme);
    let _ = window.set_theme(forced);
    paint_title_bar(window, theme, forced.or_else(|| window.theme().ok()));
}

/// The event makes each page reload its config at once instead of on its next poll.
fn apply_theme_everywhere(app: &AppHandle, theme: &str, scheme: &str) {
    let forced = forced_appearance(theme, scheme);
    if let Some(window) = app.get_webview_window("main") {
        apply_window_theme(&window, theme, scheme);
        let _ = window.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.set_theme(forced);
        apply_panel_material(&panel, theme);
        let _ = panel.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    if let Some(gauge) = app.get_webview_window(GAUGE) {
        let _ = gauge.set_theme(forced);
        paint_title_bar(&gauge, theme, forced.or_else(|| gauge.theme().ok()));
        let _ = gauge.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    refresh_dock_icon(app);
}

/// (theme, dark icon, light icon), generated by scripts/make-icons.mjs. Single-palette themes use one image for both.
const DOCK_ICONS: [(&str, &[u8], &[u8]); 6] = [
    ("classic", include_bytes!("../icons/dock/classic-dark.png"), include_bytes!("../icons/dock/classic-light.png")),
    ("metal", include_bytes!("../icons/dock/metal-dark.png"), include_bytes!("../icons/dock/metal-light.png")),
    ("frosted", include_bytes!("../icons/dock/frosted-dark.png"), include_bytes!("../icons/dock/frosted-light.png")),
    ("glass", include_bytes!("../icons/dock/glass-dark.png"), include_bytes!("../icons/dock/glass-light.png")),
    ("skeuo", include_bytes!("../icons/dock/skeuo-dark.png"), include_bytes!("../icons/dock/skeuo-light.png")),
    ("pink", include_bytes!("../icons/dock/pink-light.png"), include_bytes!("../icons/dock/pink-light.png")),
];

fn dock_icon_png(theme: &str, dark: bool) -> &'static [u8] {
    let (_, dark_png, light_png) = DOCK_ICONS.iter().find(|(name, _, _)| *name == theme).unwrap_or(&DOCK_ICONS[0]);
    if dark { dark_png } else { light_png }
}

/// Must run on the main thread.
fn refresh_dock_icon(app: &AppHandle) {
    let theme = WINDOW_THEME.lock().unwrap().clone();
    let scheme = WINDOW_SCHEME.lock().unwrap().clone();
    let appearance = forced_appearance(&theme, &scheme)
        .or_else(|| app.get_webview_window("main").and_then(|window| window.theme().ok()));
    set_dock_icon_image(dock_icon_png(&theme, appearance == Some(tauri::Theme::Dark)));
}

#[cfg(target_os = "macos")]
fn set_dock_icon_image(png: &'static [u8]) {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    let Some(mtm) = MainThreadMarker::new() else { return };
    let data = NSData::with_bytes(png);
    if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
        unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image)) };
    }
}

#[cfg(not(target_os = "macos"))]
fn set_dock_icon_image(_png: &'static [u8]) {}

/// Without a Dock icon the app has no menu bar menu, so the tray icon menu also has Appearance and Language.
static DOCK_ON: AtomicBool = AtomicBool::new(true);

fn set_dock_icon_visible(app: &AppHandle, visible: bool) {
    if DOCK_ON.swap(visible, Ordering::Relaxed) == visible {
        return;
    }
    let shown = app.get_webview_window("main").is_some_and(|window| window.is_visible().unwrap_or(false));
    let _ = app.set_dock_visibility(visible);
    if visible {
        refresh_dock_icon(app);
    }
    // The system sends the windows to the back on this change: bring an open main window forward again.
    if shown {
        show_main(app);
    }
}

type Item = MenuItem<tauri::Wry>;
type Check = CheckMenuItem<tauri::Wry>;

struct MenuSet {
    languages: Vec<(Language, Check)>,
    language: Submenu<tauri::Wry>,
    appearance: Submenu<tauri::Wry>,
    themes: Vec<(&'static str, Labels, Check)>,
}

struct Menus {
    open_item: Item,
    quit_item: Item,
    sets: Vec<MenuSet>,
}

/// `prefix` keeps the item ids of the two copies (app menu bar, tray icon menu) distinct.
fn menu_set(app: &AppHandle, prefix: &str, lang: Language, theme: &str) -> tauri::Result<MenuSet> {
    let language = Submenu::new(app, localized(lang, LANGUAGE), true)?;
    let mut languages = Vec::new();
    for (code, name) in LANGUAGES {
        let key = serde_json::json!(code);
        let id = format!("{prefix}lang-{}", key.as_str().unwrap());
        let item = CheckMenuItem::with_id(app, id, name, true, lang == code, None::<&str>)?;
        language.append(&item)?;
        languages.push((code, item));
    }
    let appearance = Submenu::new(app, localized(lang, APPEARANCE), true)?;
    let mut themes = Vec::new();
    for (id, labels) in THEMES {
        let item = CheckMenuItem::with_id(app, format!("{prefix}theme-{id}"), localized(lang, labels), true, theme == id, None::<&str>)?;
        appearance.append(&item)?;
        themes.push((id, labels, item));
    }
    Ok(MenuSet { languages, language, appearance, themes })
}

impl Menus {
    fn sync(&self, lang: Language, theme: &str) {
        for set in &self.sets {
            for (code, item) in &set.languages {
                let _ = item.set_checked(lang == *code);
            }
            let _ = set.language.set_text(localized(lang, LANGUAGE));
            let _ = set.appearance.set_text(localized(lang, APPEARANCE));
            for (id, labels, item) in &set.themes {
                let _ = item.set_checked(theme == *id);
                let _ = item.set_text(localized(lang, *labels));
            }
        }
        let _ = self.open_item.set_text(localized(lang, OPEN));
        let _ = self.quit_item.set_text(localized(lang, QUIT));
    }
}

/// The config values that the native side follows.
#[derive(Clone, PartialEq, Debug)]
struct Settings {
    lang: Language,
    theme: String,
    scheme: String,
    dock: bool,
}

impl Settings {
    fn from_config(cfg: &vitalsd::Config) -> Self {
        Self { lang: cfg.language, theme: cfg.theme.clone(), scheme: cfg.color_scheme.clone(), dock: cfg.dock_icon }
    }

    fn from_json(cfg: &serde_json::Value) -> Option<Self> {
        Some(Self {
            lang: serde_json::from_value(cfg["language"].clone()).unwrap_or_default(),
            theme: cfg["theme"].as_str()?.to_string(),
            scheme: cfg["color_scheme"].as_str().unwrap_or("auto").to_string(),
            dock: cfg["dock_icon"].as_bool().unwrap_or(true),
        })
    }
}

/// Must run on the main thread.
fn apply_settings(app: &AppHandle, settings: &Settings) {
    if let Some(menus) = app.try_state::<Menus>() {
        menus.sync(settings.lang, &settings.theme);
    }
    apply_theme_everywhere(app, &settings.theme, &settings.scheme);
    set_dock_icon_visible(app, settings.dock);
}

fn on_setting_menu(app: &AppHandle, id: &str) {
    let id = id.strip_prefix("tray:").unwrap_or(id);
    let patch = if let Some(code) = id.strip_prefix("lang-") {
        serde_json::json!({ "language": code })
    } else if let Some(theme) = id.strip_prefix("theme-") {
        serde_json::json!({ "theme": theme })
    } else {
        return;
    };
    // Use what the server saved. If the save failed, the menus go back to the state on disk.
    let settings = match set_config(patch) {
        Ok(cfg) => Settings::from_json(&cfg),
        Err(err) => {
            eprintln!("Could not save the setting: {err}");
            None
        }
    }
    .unwrap_or_else(|| Settings::from_config(&vitalsd::Config::load()));
    apply_settings(app, &settings);
}

// Status panel (config.tray_popover): a small window under the menu bar icon with all cards in one column.

const PANEL: &str = "panel";
/// Panel size in logical pixels. The height shrinks to fit the screen and the page scrolls inside.
const PANEL_W: f64 = 372.0;
const PANEL_H: f64 = 660.0;

/// Whether the panel is enabled in the settings. The tray thread syncs it every 2 seconds.
static PANEL_ON: AtomicBool = AtomicBool::new(false);
/// When the panel last hid itself on losing focus. A click on the icon first blurs the panel (which hides it)
/// and then reaches the icon; without this timestamp that click would show the panel again.
static PANEL_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// The panel is the same front end with ?panel=1. The window is transparent; the page draws the rounded corners.
fn ensure_panel(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window(PANEL) {
        return Some(window);
    }
    // A panel created before the server is up would stay on a blank failed-load page.
    if !SERVER_READY.load(Ordering::Relaxed) {
        return None;
    }
    let url: tauri::Url = format!("http://127.0.0.1:{}/?panel=1&app=1&k={}&v={}", server_port(), app_key(), vitalsd::BUILD_ID).parse().ok()?;
    let handle = app.clone();
    let window = tauri::WebviewWindowBuilder::new(app, PANEL, tauri::WebviewUrl::External(url))
        .title("Vitals")
        .inner_size(PANEL_W, PANEL_H)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .visible(false)
        // Panel buttons navigate to /__panel/<action>. It is intercepted here and the page stays where it is.
        .on_navigation(move |url| match url.path().strip_prefix("/__panel/") {
            Some(action) => {
                run_page_action_later(&handle, PANEL, action);
                false
            }
            None => true,
        })
        .build()
        .map_err(|err| eprintln!("Could not create the status panel: {err}"))
        .ok()?;
    let cfg = vitalsd::Config::load();
    let forced = forced_appearance(&cfg.theme, &cfg.color_scheme);
    let _ = window.set_theme(forced);
    apply_panel_material(&window, &cfg.theme);
    let panel = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Focused(false) = event {
            let _ = panel.hide();
            *PANEL_HIDDEN_AT.lock().unwrap() = Some(std::time::Instant::now());
        }
    });
    Some(window)
}

/// Directly below the icon and centred on it, pulled back inside the screen. All values are physical pixels.
/// icon = (x, y, width, height); work = the screen's work area (x, y, width, height). Returns (x, y, width, height).
fn panel_frame(icon: (f64, f64, f64, f64), work: (f64, f64, f64, f64), scale: f64) -> (f64, f64, f64, f64) {
    let margin = 8.0 * scale;
    let width = (PANEL_W * scale).min(work.2 - margin * 2.0);
    let y = (icon.1 + icon.3).max(work.1) + 4.0 * scale;
    let height = (PANEL_H * scale).min(work.1 + work.3 - y - margin).max(160.0 * scale);
    let x = (icon.0 + icon.2 / 2.0 - width / 2.0).clamp(work.0 + margin, (work.0 + work.2 - width - margin).max(work.0 + margin));
    (x.round(), y.round(), width.round(), height.round())
}

fn toggle_panel(app: &AppHandle, rect: tauri::Rect) {
    let Some(window) = ensure_panel(app) else { return };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    if PANEL_HIDDEN_AT.lock().unwrap().is_some_and(|at| at.elapsed() < std::time::Duration::from_millis(350)) {
        return;
    }
    // The tray reports physical pixels. If it ever reports logical ones, the panel screen's scale converts them.
    let fallback = window.scale_factor().unwrap_or(2.0);
    let position = rect.position.to_physical::<f64>(fallback);
    let size = rect.size.to_physical::<f64>(fallback);
    let icon = (position.x, position.y, size.width, size.height);
    let monitor = window
        .monitor_from_point(icon.0 + icon.2 / 2.0, icon.1 + icon.3 / 2.0)
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let (scale, work) = match &monitor {
        Some(m) => {
            let area = m.work_area();
            (m.scale_factor(), (area.position.x as f64, area.position.y as f64, area.size.width as f64, area.size.height as f64))
        }
        None => (fallback, (0.0, 0.0, 1440.0 * fallback, 900.0 * fallback)),
    };
    let (x, y, width, height) = panel_frame(icon, work, scale);
    let _ = window.set_size(tauri::PhysicalSize::new(width as u32, height as u32));
    let _ = window.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    let _ = window.show();
    let _ = window.set_focus();
}

// Floating window: a small always-on-top window with a few charts. It is the same front end with ?gauge=1.

const GAUGE: &str = "gauge";
/// Logical pixels. The height fits the default four charts; the page reports its real height after layout (see fit_gauge).
const GAUGE_W: f64 = 340.0;
const GAUGE_H: f64 = 548.0;
const GAUGE_MIN: (f64, f64) = (280.0, 180.0);

/// Top-right corner of the work area, with a margin. All values are physical pixels.
/// work = (x, y, width, height); size = outer window size (width, height). Returns the top-left corner (x, y).
fn gauge_origin(work: (f64, f64, f64, f64), size: (f64, f64), scale: f64) -> (f64, f64) {
    let margin = 20.0 * scale;
    let x = (work.0 + work.2 - size.0 - margin).max(work.0);
    let y = (work.1 + margin).min((work.1 + work.3 - size.1).max(work.1));
    (x, y)
}

/// Clamps the content height that the page reports (logical pixels) to the minimum and to the work area less the title bar.
fn gauge_height(wanted: f64, work_height: f64) -> f64 {
    let most = (work_height - 80.0).max(GAUGE_MIN.1);
    wanted.clamp(GAUGE_MIN.1, most)
}

/// A loaded page is most of what a window costs (60 MB and more for this one), so a floating window that has been
/// put away for this long is destroyed. `ensure_gauge` makes it again, in the same place, when it is next opened.
const GAUGE_IDLE: std::time::Duration = std::time::Duration::from_secs(60);
/// When "back to the full window" hid the floating window. None while it is open, or after it is destroyed.
static GAUGE_PUT_AWAY: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
/// Position and size of the destroyed floating window, for the next one.
static GAUGE_FRAME: std::sync::Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>> = std::sync::Mutex::new(None);

/// The tray thread calls this every 2 s.
fn release_idle_gauge(app: &AppHandle) {
    if !GAUGE_PUT_AWAY.lock().unwrap().is_some_and(|at| at.elapsed() >= GAUGE_IDLE) {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Windows are shown on this thread, so the check and the destroy cannot be split by `show_gauge`.
        if GAUGE_PUT_AWAY.lock().unwrap().take().is_none() {
            return;
        }
        let Some(window) = handle.get_webview_window(GAUGE) else { return };
        if let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) {
            *GAUGE_FRAME.lock().unwrap() = Some((position, size));
        }
        let _ = window.destroy();
    });
}

fn ensure_gauge(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window(GAUGE) {
        return Some(window);
    }
    if !SERVER_READY.load(Ordering::Relaxed) {
        return None;
    }
    let url: tauri::Url = format!("http://127.0.0.1:{}/?gauge=1&app=1&k={}&v={}", server_port(), app_key(), vitalsd::BUILD_ID).parse().ok()?;
    let window = tauri::WebviewWindowBuilder::new(app, GAUGE, tauri::WebviewUrl::External(url))
        .title("Vitals")
        .inner_size(GAUGE_W, GAUGE_H)
        .min_inner_size(GAUGE_MIN.0, GAUGE_MIN.1)
        .resizable(true)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .title_bar_style(tauri::TitleBarStyle::Transparent)
        .hidden_title(true)
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|err| eprintln!("Could not create the floating window: {err}"))
        .ok()?;
    let cfg = vitalsd::Config::load();
    let forced = forced_appearance(&cfg.theme, &cfg.color_scheme);
    let _ = window.set_theme(forced);
    paint_title_bar(&window, &cfg.theme, forced.or_else(|| window.theme().ok()));
    // Top-right corner of the screen that holds the main window.
    let monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    if let (Some(m), Ok(size)) = (monitor, window.outer_size()) {
        let area = m.work_area();
        let work = (area.position.x as f64, area.position.y as f64, area.size.width as f64, area.size.height as f64);
        let (x, y) = gauge_origin(work, (size.width as f64, size.height as f64), m.scale_factor());
        let _ = window.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    }
    if let Some((position, size)) = GAUGE_FRAME.lock().unwrap().take() {
        let _ = window.set_size(size);
        let _ = window.set_position(position);
    }
    let handle = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::ThemeChanged(appearance) = event {
            let theme = WINDOW_THEME.lock().unwrap().clone();
            paint_title_bar(&handle, &theme, Some(*appearance));
        }
    });
    Some(window)
}

fn show_gauge(app: &AppHandle) {
    let Some(window) = ensure_gauge(app) else { return };
    *GAUGE_PUT_AWAY.lock().unwrap() = None;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// Follows the content height that the page reports. The width is left alone: a width the user dragged stays.
fn fit_gauge(app: &AppHandle, wanted: f64) {
    let Some(window) = app.get_webview_window(GAUGE) else { return };
    let scale = window.scale_factor().unwrap_or(2.0);
    let Ok(current) = window.inner_size() else { return };
    let work_height = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.work_area().size.height as f64 / m.scale_factor())
        .unwrap_or(900.0);
    let height = gauge_height(wanted, work_height);
    if (current.height as f64 / scale - height).abs() > 2.0 {
        let _ = window.set_size(tauri::LogicalSize::new(current.width as f64 / scale, height));
    }
}

/// Actions that a page hands to the native side. The page navigates to /__panel/<action>; the navigation is
/// intercepted and the page stays where it is.
///   open / full → show the main window (full also hides the floating window); gauge → switch to the floating window;
///   quit → exit; size/<height> → fit the floating window to its content (accepted from the floating window only).
const PROJECT_URL: &str = "https://github.com/LoveHRTF/Vitals";

fn run_page_action(app: &AppHandle, from: &str, action: &str) {
    if from == PANEL {
        if let Some(panel) = app.get_webview_window(PANEL) {
            let _ = panel.hide();
        }
    }
    match action {
        "open" => show_main(app),
        "quit" => app.exit(0),
        "gauge" => show_gauge(app),
        // The page cannot leave the webview, so the project page opens in the default browser.
        "github" => {
            let _ = std::process::Command::new("/usr/bin/open").arg(PROJECT_URL).spawn();
        }
        "full" => {
            if let Some(gauge) = app.get_webview_window(GAUGE) {
                let _ = gauge.hide();
                *GAUGE_PUT_AWAY.lock().unwrap() = Some(std::time::Instant::now());
            }
            show_main(app);
        }
        _ => {
            if let Some(height) = action.strip_prefix("size/").and_then(|h| h.parse::<f64>().ok()) {
                if from == GAUGE && height.is_finite() {
                    fit_gauge(app, height);
                }
            }
        }
    }
}

/// Navigation callbacks must use this and must not run the action directly. Tauri calls them on the main thread
/// while it holds the plugin store lock, and creating a window (the first switch to the floating window) takes the
/// same lock: the main thread waits on itself and the app freezes. `run_on_main_thread` runs at once when called on
/// the main thread, so it is queued from another thread and runs after the callback returns and the lock is free.
fn run_page_action_later(app: &AppHandle, from: &str, action: &str) {
    let (app, from, action) = (app.clone(), from.to_string(), action.to_string());
    std::thread::spawn(move || {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || run_page_action(&handle, &from, &action));
    });
}

fn paint_title_bar(window: &tauri::WebviewWindow, theme: &str, appearance: Option<tauri::Theme>) {
    let color = chrome_color(theme).map(|(dark, light)| {
        let (r, g, b) = if appearance == Some(tauri::Theme::Dark) { dark } else { light };
        tauri::window::Color(r, g, b, 255)
    });
    let _ = window.set_background_color(color);
}

fn panel_material(theme: &str) -> Option<tauri::utils::config::WindowEffectsConfig> {
    use tauri::window::{Effect, EffectState, EffectsBuilder};

    // Match the panel's CSS corners. Liquid Glass falls back to vibrancy on older macOS.
    let effects = EffectsBuilder::new().state(EffectState::Active);
    match theme {
        "glass" => Some(effects.effects([Effect::LiquidGlassRegular, Effect::Sidebar]).radius(18.0).build()),
        // Sidebar and the window-background materials read as a solid sheet here; the HUD material keeps the
        // blurred desktop visible.
        "frosted" => Some(effects.effect(Effect::HudWindow).radius(8.0).build()),
        _ => None,
    }
}

fn apply_panel_material(panel: &tauri::WebviewWindow, theme: &str) {
    if let Err(err) = panel.set_effects(panel_material(theme)) {
        eprintln!("Could not update panel material: {err}");
    }
}

pub fn run() {
    let startup_language = serde_json::json!(vitalsd::Config::load().language);
    tauri::Builder::default()
        // Page → native actions (see run_page_action). The main window comes from tauri.conf.json and cannot take
        // its own navigation callback, so a plugin intercepts /__panel/<action> on every window.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("vitals-actions")
                .js_init_script(format!("if (location.pathname === '/splash.html') window.vitalsLanguage = {startup_language}"))
                .on_navigation(|webview, url| match url.path().strip_prefix("/__panel/") {
                    Some(action) => {
                        run_page_action_later(webview.app_handle(), webview.label(), action);
                        false
                    }
                    None => true,
                })
                .build(),
        )
        .setup(|app| {
            // The vitalsd server runs in-process and is restarted if it fails, so a crash does not leave a dead port.
            let port = server_port();
            std::thread::spawn(move || {
                loop {
                    let opts = vitalsd::ServeOpts { port, lan: false, bind: None, token: None, require_token: false, app_key: Some(app_key().to_string()) };
                    match vitalsd::run_serve(opts) {
                        Ok(()) => break, // clean shutdown (ctrl-c): the app exits too
                        Err(e) => {
                            *SERVER_ERROR.lock().unwrap() = Some(e.to_string());
                            eprintln!("vitalsd server error: {} — restart in 2s", e);
                            std::thread::sleep(std::time::Duration::from_secs(2));
                        }
                    }
                }
            });
            // Do not wait for the server here: that blocks the main thread with no window and no menu bar icon.
            // The window shows the bundled splash page (splash.html in tauri.conf.json) and
            // open_when_server_is_ready navigates once the server answers.
            let cfg = vitalsd::Config::load();
            let lang = cfg.language;
            let handle = app.handle().clone();
            let open_item = MenuItem::with_id(app, "open", localized(lang, OPEN), true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", localized(lang, QUIT), true, None::<&str>)?;
            let tray_set = menu_set(&handle, "tray:", lang, &cfg.theme)?;
            let menu = Menu::with_items(app, &[
                &open_item,
                &PredefinedMenuItem::separator(app)?,
                &tray_set.appearance,
                &tray_set.language,
                &PredefinedMenuItem::separator(app)?,
                &quit_item,
            ])?;

            // App menu bar: keep the system Edit / Window / Help menus and their shortcuts; Language and Appearance go last.
            let app_set = menu_set(&handle, "", lang, &cfg.theme)?;
            let main_menu = Menu::default(app.handle())?;
            main_menu.append(&app_set.language)?;
            main_menu.append(&app_set.appearance)?;
            app.set_menu(main_menu)?;
            app.manage(Menus { open_item, quit_item, sets: vec![app_set, tray_set] });

            if let Some(window) = app.get_webview_window("main") {
                apply_window_theme(&window, &cfg.theme, &cfg.color_scheme);
                let handle = window.clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::ThemeChanged(appearance) => {
                        let theme = WINDOW_THEME.lock().unwrap().clone();
                        paint_title_bar(&handle, &theme, Some(*appearance));
                        refresh_dock_icon(handle.app_handle());
                    }
                    // While the panel is enabled or the Dock icon is hidden, the app lives in the menu bar and closing
                    // the main window only hides it. A destroyed window could not be brought back by "Open Vitals".
                    tauri::WindowEvent::CloseRequested { api, .. }
                        if PANEL_ON.load(Ordering::Relaxed) || !DOCK_ON.load(Ordering::Relaxed) =>
                    {
                        api.prevent_close();
                        let _ = handle.hide();
                    }
                    _ => {}
                });
            }
            refresh_dock_icon(&handle);
            set_dock_icon_visible(&handle, cfg.dock_icon);
            app.on_menu_event(|app, event| {
                // The tray's own callback handles the tray icon menu items (the `tray:` ones, open, quit).
                let id = event.id.as_ref();
                if !id.starts_with("tray:") {
                    on_setting_menu(app, id);
                }
            });

            let tray_icon = tauri::image::Image::from_bytes(TRAY_ICON_PNG)?;
            let tray = TrayIconBuilder::with_id("vitals-tray")
                .icon_templated(tray_icon)
                .menu(&menu)
                // Panel enabled: left click opens the panel, right click still shows the menu. Disabled: both show the menu.
                .show_menu_on_left_click(!cfg.tray_popover)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                        if PANEL_ON.load(Ordering::Relaxed) {
                            toggle_panel(tray.app_handle(), rect);
                        }
                    }
                })
                .tooltip("Vitals")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    id if id.starts_with("tray:") => on_setting_menu(app, id),
                    _ => {}
                })
                .build(app)?;

            // Tray thread: every 2 s it follows config changes and, when config.tray_readout is on, updates the
            // menu bar text ("CPU 42% · MEM 18G").
            {
                let tray2 = tray.clone();
                let handle = app.handle().clone();
                PANEL_ON.store(cfg.tray_popover, Ordering::Relaxed);
                let startup = Settings::from_config(&cfg);
                std::thread::spawn(move || {
                    let mut last = String::new();
                    let mut readout_on: Option<bool> = None;
                    // The panel window does not exist until the server is ready (open_when_server_is_ready).
                    let mut panel_on = false;
                    let mut applied = startup.clone();
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        release_idle_gauge(&handle);
                        let config = http("GET", "/api/v1/config", None)
                            .ok()
                            .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok());
                        if let Some(settings) = config.as_ref().and_then(Settings::from_json) {
                            if settings != applied {
                                applied = settings.clone();
                                let handle2 = handle.clone();
                                let _ = handle.run_on_main_thread(move || apply_settings(&handle2, &settings));
                            }
                        }
                        // Panel switched on: create the window ahead of time so the first click has content. Off: destroy it.
                        if let Some(want) = config.as_ref().and_then(|v| v["tray_popover"].as_bool()) {
                            if want != panel_on {
                                panel_on = want;
                                PANEL_ON.store(want, Ordering::Relaxed);
                                let _ = tray2.set_show_menu_on_left_click(!want);
                                let handle2 = handle.clone();
                                let _ = handle.run_on_main_thread(move || {
                                    if want {
                                        ensure_panel(&handle2);
                                    } else if let Some(panel) = handle2.get_webview_window(PANEL) {
                                        let _ = panel.destroy();
                                    }
                                });
                            }
                        }
                        let on = config.as_ref().and_then(|v| v["tray_readout"].as_bool());
                        if on != readout_on {
                            readout_on = on;
                            if on == Some(false) {
                                last.clear();
                                let _ = tray2.set_title(None::<&str>);
                            }
                        }
                        if on != Some(true) {
                            continue;
                        }
                        let body = match http("GET", "/api/v1/snapshot", None) {
                            Ok(b) => b,
                            Err(_) => continue,
                        };
                        let v: serde_json::Value = match serde_json::from_str(&body) {
                            Ok(v) => v,
                            Err(_) => continue,
                        };
                        let cpu = v["cpu"]["util"].as_f64().unwrap_or(0.0) * 100.0;
                        let mem = v["mem"]["used_gb"].as_f64().unwrap_or(0.0);
                        let title = format!("CPU {:.0}% · MEM {:.0}G", cpu, mem);
                        if title != last {
                            last = title.clone();
                            let _ = tray2.set_title(Some(title));
                        }
                    }
                });
            }

            // Opening the app shows a window at once (the splash page first). At login the LaunchAgent starts this
            // executable with `--serve`: no window then, only the menu bar item.
            if !std::env::args().any(|arg| arg == "--serve") {
                show_main(app.handle());
            }
            open_when_server_is_ready(app.handle().clone(), port, lang);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            set_config,
            toggle_lan,
            lan_state,
            install_autostart,
            uninstall_autostart,
            autostart_installed
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // A click on the Dock icon brings the main window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Startup {
    /// Nothing listens on the port yet: the server is starting.
    Starting,
    /// The port accepts connections but the answer is not from Vitals: another program holds it. The server retries
    /// the bind every second.
    PortBusy,
}

/// Text for the splash page. `waited` is the seconds waited so far; `error` is why the server last failed to start.
/// Empty for the first few seconds.
fn startup_status(state: Startup, waited: u64, error: Option<&str>, port: u16, lang: Language) -> String {
    if let Some(err) = error {
        return localized(lang, [
            "The local service could not start: {}. Retrying every 2 seconds.",
            "El servicio local no pudo iniciarse: {}. Se reintentará cada 2 segundos.",
            "Échec du démarrage du service local : {}. Nouvel essai toutes les 2 secondes.",
            "ローカルサービスを起動できませんでした：{}。2 秒ごとに再試行します。",
            "로컬 서비스 시작 실패: {}. 2초마다 다시 시도합니다.",
            "本机服务启动失败：{}。每 2 秒重试一次。", "本機服務啟動失敗：{}。每 2 秒重試一次。",
        ]).replace("{}", err);
    }
    if waited < 4 { return String::new(); }
    match state {
        Startup::PortBusy => localized(lang, [
            "Port {} is in use by another program. Vitals continues as soon as it is free.",
            "El puerto {} está ocupado. Vitals continuará cuando quede libre.",
            "Le port {} est occupé. Vitals reprendra dès qu’il sera libre.",
            "ポート {} が使用中です。空き次第、起動を続けます。",
            "포트 {} 사용 중입니다. 포트가 비면 자동으로 계속합니다.",
            "端口 {} 正被另一个程序占用，Vitals 在等它空出来。退出那个程序后这里会自动继续。",
            "連接埠 {} 正由其他程式使用。釋出後 Vitals 會自動繼續。",
        ]).replace("{}", &port.to_string()),
        Startup::Starting => localized(lang, [
            "The local service is still starting ({} s).", "Iniciando el servicio local ({} s).",
            "Démarrage du service local ({} s).", "ローカルサービスを起動中（{} 秒）。",
            "로컬 서비스 시작 중 ({}초).", "本机服务还在启动，已等待 {} 秒。", "本機服務啟動中，已等候 {} 秒。",
        ]).replace("{}", &waited.to_string()),
    }
}

/// Waits in the background until the in-process server answers, then navigates the main window from the splash page
/// to the real UI. There is no time limit, so a slow start never leaves a dead page.
fn open_when_server_is_ready(app: AppHandle, port: u16, lang: Language) {
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut shown = String::new();
        loop {
            // The answer must come from Vitals itself: when another program holds the port, a connection is not readiness.
            let answer = http("GET", "/api/v1/config", None);
            let ready = answer
                .as_ref()
                .ok()
                .and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
                .is_some_and(|config| config.get("theme").is_some());
            if ready {
                break;
            }
            let state = if answer.is_ok() { Startup::PortBusy } else { Startup::Starting };
            let error = SERVER_ERROR.lock().unwrap().clone();
            let status = startup_status(state, started.elapsed().as_secs(), error.as_deref(), port, lang);
            if status != shown {
                if let (Some(window), Ok(text)) = (app.get_webview_window("main"), serde_json::to_string(&status)) {
                    let _ = window.eval(format!("window.vitalsStatus && window.vitalsStatus({text})"));
                }
                shown = status;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        SERVER_READY.store(true, Ordering::Relaxed);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            // Cache-busting query string. WKWebView keeps a persistent data store and would serve a cached old
            // index.html after a restart. BUILD_ID changes with every build, so the URL misses the cache.
            if let Some(window) = handle.get_webview_window("main") {
                let url: tauri::Url = format!("http://127.0.0.1:{}/?app=1&k={}&v={}", port, app_key(), vitalsd::BUILD_ID).parse().expect("valid url");
                // Startup log line for "the window is blank" reports: how long the wait was and which page was left.
                let from = window.url().map(|u| u.to_string()).unwrap_or_default();
                eprintln!("Vitals: service ready after {:.1}s, main window {from} -> {url}", started.elapsed().as_secs_f64());
                let _ = window.navigate(url);
            }
            if PANEL_ON.load(Ordering::Relaxed) {
                ensure_panel(&handle);
            }
            replay_test_actions(&handle);
        });
    });
}

/// Test hook: `VITALS_TEST_ACTIONS=gauge,full,panel:gauge` makes the pages "click" these buttons in turn. Every
/// 3 seconds the page in the named window navigates to /__panel/<action>, the same path as a real click (page
/// navigation → navigation callback → run_page_action). Each item is `action` or `window:action`; with no window,
/// `full` belongs to the floating window and everything else to the main window. It shows that this path does not
/// freeze where there is no Accessibility permission to click buttons. Leave the variable unset in normal use.
fn replay_test_actions(app: &AppHandle) {
    let Ok(actions) = std::env::var("VITALS_TEST_ACTIONS") else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        for action in actions.split(',').map(str::trim).filter(|a| !a.is_empty()) {
            std::thread::sleep(std::time::Duration::from_secs(3));
            let (label, action) = match action.split_once(':') {
                Some((label, action)) => (label, action),
                None => (if action == "full" { GAUGE } else { "main" }, action),
            };
            let script = format!("window.location.href = '/__panel/{}'", action.replace(['\'', '\\'], ""));
            eprintln!("Vitals: test action {action} in {label}");
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.eval(script);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_languages_match_saved_settings_and_have_labels() {
        let codes = ["en", "es", "fr", "ja", "ko", "zh", "zh-Hant"];
        for ((lang, name), code) in LANGUAGES.into_iter().zip(codes) {
            assert_eq!(serde_json::json!(lang), code);
            let cfg = serde_json::json!({ "language": code, "theme": "classic" });
            assert_eq!(Settings::from_json(&cfg).unwrap().lang, lang);
            assert!(!name.is_empty());
            for labels in [LANGUAGE, APPEARANCE, OPEN, QUIT].into_iter().chain(THEMES.map(|(_, labels)| labels)) {
                assert!(!localized(lang, labels).is_empty());
            }
        }
    }

    #[test]
    fn appearance_menu_lists_the_themes_in_the_agreed_order() {
        let order: Vec<&str> = THEMES.iter().map(|(id, _)| *id).collect();
        assert_eq!(order, ["classic", "glass", "frosted", "skeuo", "metal", "pink"]);
        // Every theme the server accepts is in the menu, and nothing else
        let mut ours = order.clone();
        let mut theirs = vitalsd::config::THEMES.to_vec();
        ours.sort();
        theirs.sort();
        assert_eq!(ours, theirs);
    }

    #[test]
    fn floating_window_sits_in_the_top_right_corner_and_stays_on_screen() {
        // 2x screen; the work area starts below the menu bar
        let work = (0.0, 50.0, 3024.0, 1850.0);
        assert_eq!(gauge_origin(work, (680.0, 1150.0), 2.0), (3024.0 - 680.0 - 40.0, 90.0));
        // A second screen on the right
        assert_eq!(gauge_origin((3024.0, 0.0, 1920.0, 1080.0), (340.0, 580.0), 1.0), (3024.0 + 1920.0 - 340.0 - 20.0, 20.0));
        // Window taller and wider than the screen: it stays at the top-left corner, not off screen
        assert_eq!(gauge_origin((0.0, 25.0, 600.0, 400.0), (700.0, 500.0), 1.0), (0.0, 25.0));
    }

    #[test]
    fn floating_window_height_follows_the_cards_within_the_screen() {
        assert_eq!(gauge_height(548.0, 1000.0), 548.0);
        assert_eq!(gauge_height(40.0, 1000.0), GAUGE_MIN.1);
        assert_eq!(gauge_height(2400.0, 1000.0), 920.0);
        assert_eq!(gauge_height(600.0, 200.0), GAUGE_MIN.1);
    }

    #[test]
    fn appearance_follows_the_setting_except_for_colour_themes() {
        assert_eq!(forced_appearance("glass", "auto"), None);
        assert_eq!(forced_appearance("glass", "light"), Some(tauri::Theme::Light));
        assert_eq!(forced_appearance("metal", "dark"), Some(tauri::Theme::Dark));
        assert_eq!(forced_appearance("skeuo", "something else"), None);
        for scheme in ["auto", "light", "dark"] {
            assert_eq!(forced_appearance("pink", scheme), Some(tauri::Theme::Light));
        }
    }

    #[test]
    fn panel_uses_native_materials_only_for_glass_themes() {
        use tauri::window::Effect;
        let glass = panel_material("glass").unwrap();
        assert_eq!(glass.effects, [Effect::LiquidGlassRegular, Effect::Sidebar]);
        assert_eq!(glass.radius, Some(18.0));
        let frosted = panel_material("frosted").unwrap();
        assert_eq!(frosted.effects, [Effect::HudWindow]);
        assert_eq!(frosted.radius, Some(8.0));
        assert!(panel_material("classic").is_none());
    }

    #[test]
    fn every_theme_has_its_own_dock_icon() {
        let png = [0x89, b'P', b'N', b'G'];
        let mut seen = std::collections::HashSet::new();
        for (id, _) in THEMES {
            assert!(DOCK_ICONS.iter().any(|(name, _, _)| *name == id), "{id} has no Dock icon");
            for dark in [true, false] {
                let icon = dock_icon_png(id, dark);
                assert_eq!(icon[..4], png, "{id}: not a PNG");
                seen.insert(icon.as_ptr());
            }
        }
        // Five themes have a dark and a light icon; Sakura Pink has one
        assert_eq!(seen.len(), 11);
        assert_eq!(dock_icon_png("no such theme", true).as_ptr(), dock_icon_png("classic", true).as_ptr());
    }

    #[test]
    fn native_settings_are_read_from_the_config_json() {
        let cfg = serde_json::json!({ "language": "zh", "theme": "skeuo", "color_scheme": "dark", "dock_icon": false });
        assert_eq!(
            Settings::from_json(&cfg),
            Some(Settings { lang: Language::Zh, theme: "skeuo".into(), scheme: "dark".into(), dock: false })
        );
        // A reply from an older server lacks the new fields: follow the system, show the Dock icon
        let old = serde_json::json!({ "language": "en", "theme": "glass" });
        assert_eq!(
            Settings::from_json(&old),
            Some(Settings { lang: Language::En, theme: "glass".into(), scheme: "auto".into(), dock: true })
        );
        assert_eq!(Settings::from_json(&serde_json::json!({ "error": "busy" })), None);
    }

    // 2x screen: the menu bar is 48 physical pixels high and the work area starts at y=50
    const WORK: (f64, f64, f64, f64) = (0.0, 50.0, 3456.0, 2100.0);

    #[test]
    fn startup_page_stays_quiet_at_first_then_says_why_it_is_waiting() {
        assert_eq!(startup_status(Startup::Starting, 2, None, 8787, Language::En), "");
        assert_eq!(startup_status(Startup::PortBusy, 2, None, 8787, Language::Zh), "");
        assert!(startup_status(Startup::Starting, 12, None, 8787, Language::En).contains("12 s"));
        assert!(startup_status(Startup::Starting, 12, None, 8787, Language::Zh).contains("12 秒"));
        assert!(startup_status(Startup::PortBusy, 12, None, 8787, Language::En).contains("Port 8787 is in use"));
        assert!(startup_status(Startup::PortBusy, 12, None, 8787, Language::Zh).contains("端口 8787"));
        // A server error is shown at once
        assert!(startup_status(Startup::Starting, 0, Some("disk full"), 8787, Language::En).contains("disk full"));
        assert!(startup_status(Startup::PortBusy, 0, Some("磁盘已满"), 8787, Language::Zh).contains("磁盘已满"));
    }

    #[test]
    fn panel_sits_centred_under_the_icon() {
        let (x, y, w, h) = panel_frame((1700.0, 0.0, 60.0, 48.0), WORK, 2.0);
        assert_eq!(w, PANEL_W * 2.0);
        assert_eq!(x, 1700.0 + 30.0 - w / 2.0);
        assert_eq!(y, 58.0);
        assert_eq!(h, PANEL_H * 2.0);
    }

    #[test]
    fn panel_stays_on_screen_near_the_right_edge() {
        let (x, _, w, _) = panel_frame((3400.0, 0.0, 50.0, 48.0), WORK, 2.0);
        assert_eq!(x + w, 3456.0 - 16.0);
    }

    #[test]
    fn panel_shrinks_on_a_short_screen() {
        let (_, y, _, h) = panel_frame((800.0, 0.0, 50.0, 48.0), (0.0, 50.0, 2560.0, 1000.0), 2.0);
        assert!(y + h <= 1050.0 - 16.0 + 0.5);
        assert!(h < PANEL_H * 2.0);
    }
}
