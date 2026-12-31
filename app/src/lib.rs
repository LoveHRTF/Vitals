//! Vitals.app Tauri 2 shell：窗口 + 菜单栏托盘 + LAN 开关 + 开机自启。
//! server 就是进程内同一个 vitalsd axum 实例（DESIGN §3 关键决策：单二进制双壳）。

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

// 托盘图标：template 风格（系统按明暗菜单栏自动着色），44×44 透明底黑色心电 glyph。
const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

static LAN_ON: AtomicBool = AtomicBool::new(false);
/// 进程内的服务已经能回答请求了（在那之前主窗口显示的是包内的启动页）
static SERVER_READY: AtomicBool = AtomicBool::new(false);
/// 服务最近一次启动失败的原因（比如端口被别的程序占了），启动页上会显示
static SERVER_ERROR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn server_port() -> u16 {
    vitalsd::Config::load().port
}

/// 极简 HTTP（loopback，token 豁免）
fn http(method: &str, path: &str, body: Option<&str>) -> Result<String, String> {
    let port = server_port();
    let mut stream = std::net::TcpStream::connect(format!("127.0.0.1:{}", port)).map_err(|e| e.to_string())?;
    let timeout = Some(std::time::Duration::from_secs(3));
    stream.set_read_timeout(timeout).map_err(|e| e.to_string())?;
    stream.set_write_timeout(timeout).map_err(|e| e.to_string())?;
    let mut req = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n", method, path, port);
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
    // 去掉 header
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

/// 外观菜单里的界面风格：(配置值, 英文名, 中文名)。配置值与 vitalsd::config::THEMES 一致。
/// 名字按设计语言起，不按系统版本。
const THEMES: [(&str, &str, &str); 6] = [
    ("classic", "Default", "默认"),
    ("glass", "Liquid Glass", "液态玻璃"),
    ("frosted", "Frosted Glass", "毛玻璃"),
    ("skeuo", "Skeuomorphic", "拟物"),
    ("metal", "Classic Metal", "经典金属"),
    ("pink", "Sakura Pink", "樱花粉"),
];

/// 只有浅色的风格：窗口固定成浅色
const LIGHT_ONLY: [&str; 1] = ["pink"];

fn language_label(zh: bool) -> &'static str {
    if zh { "语言" } else { "Language" }
}

fn appearance_label(zh: bool) -> &'static str {
    if zh { "外观" } else { "Appearance" }
}

fn open_label(zh: bool) -> &'static str {
    if zh { "打开 Vitals" } else { "Open Vitals" }
}

fn quit_label(zh: bool) -> &'static str {
    if zh { "退出" } else { "Quit Vitals" }
}

/// 当前界面风格和明暗设置（系统深浅色切换时要按它们重新给标题栏上色、换 Dock 图标）
static WINDOW_THEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
static WINDOW_SCHEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// 标题栏是透明的，露出来的是窗口底色：让它和各风格的顶栏接上。
/// (深色, 浅色)；默认风格不动窗口底色，保持原样。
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

/// 窗口固定成浅色 / 深色，还是跟随系统（None）。
/// 只有一种配色的颜色主题永远是浅色；其余看设置里的明暗模式（auto / light / dark）。
/// 固定之后网页里的 prefers-color-scheme 也跟着变，页面自己的 data-scheme 与之一致。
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

/// 界面风格或明暗设置换了：主窗口重新上色、Dock 图标换成这套风格的；菜单栏面板没有标题栏，只需要跟着固定 / 跟随系统。
/// 两个窗口里的页面各发一个事件，让它们马上重新取配置（页面自己也会在一两秒内靠配置版本号跟上）。
fn apply_theme_everywhere(app: &AppHandle, theme: &str, scheme: &str) {
    let forced = forced_appearance(theme, scheme);
    if let Some(window) = app.get_webview_window("main") {
        apply_window_theme(&window, theme, scheme);
        let _ = window.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.set_theme(forced);
        let _ = panel.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    if let Some(gauge) = app.get_webview_window(GAUGE) {
        let _ = gauge.set_theme(forced);
        paint_title_bar(&gauge, theme, forced.or_else(|| gauge.theme().ok()));
        let _ = gauge.eval("window.dispatchEvent(new Event('vitals-config'))");
    }
    refresh_dock_icon(app);
}

// ---- Dock 图标：每套界面风格一张，和菜单栏图标是同一条心电线（scripts/make-icons.mjs 生成） ----

/// (风格, 深色版, 浅色版)。只有一种配色的风格两栏是同一张。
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

/// 按当前风格和实际的明暗换 Dock 图标。只能在主线程调。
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

/// Dock 里显不显示图标（设置里的开关）。关掉后 App 没有自己的菜单栏菜单，外观 / 语言从菜单栏图标的右键菜单进。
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
    // 切换时系统会把窗口收到后面：原来开着的主窗口叫回来
    if shown {
        show_main(app);
    }
}

// ---- 原生菜单：外观 / 语言各有两份——App 菜单栏里一份，菜单栏图标的右键菜单里一份 ----

type Item = MenuItem<tauri::Wry>;
type Check = CheckMenuItem<tauri::Wry>;

struct MenuSet {
    english: Check,
    chinese: Check,
    language: Submenu<tauri::Wry>,
    appearance: Submenu<tauri::Wry>,
    themes: Vec<(&'static str, &'static str, &'static str, Check)>,
}

struct Menus {
    open_item: Item,
    quit_item: Item,
    sets: Vec<MenuSet>,
}

/// 建一份“语言 + 外观”子菜单。`prefix` 加在菜单项 id 前面，两份菜单的 id 不能重。
/// 语言名永远用它自己的文字；菜单标题跟随当前界面语言。
fn menu_set(app: &AppHandle, prefix: &str, zh: bool, theme: &str) -> tauri::Result<MenuSet> {
    let english = CheckMenuItem::with_id(app, format!("{prefix}lang-en"), "English", true, !zh, None::<&str>)?;
    let chinese = CheckMenuItem::with_id(app, format!("{prefix}lang-zh"), "简体中文", true, zh, None::<&str>)?;
    let language = Submenu::with_items(app, language_label(zh), true, &[&english, &chinese])?;
    let appearance = Submenu::new(app, appearance_label(zh), true)?;
    let mut themes = Vec::new();
    for (id, en, cn) in THEMES {
        let item = CheckMenuItem::with_id(app, format!("{prefix}theme-{id}"), if zh { cn } else { en }, true, theme == id, None::<&str>)?;
        appearance.append(&item)?;
        themes.push((id, en, cn, item));
    }
    Ok(MenuSet { english, chinese, language, appearance, themes })
}

impl Menus {
    fn sync(&self, zh: bool, theme: &str) {
        for set in &self.sets {
            let _ = set.english.set_checked(!zh);
            let _ = set.chinese.set_checked(zh);
            let _ = set.language.set_text(language_label(zh));
            let _ = set.appearance.set_text(appearance_label(zh));
            for (id, en, cn, item) in &set.themes {
                let _ = item.set_checked(theme == *id);
                let _ = item.set_text(if zh { *cn } else { *en });
            }
        }
        let _ = self.open_item.set_text(open_label(zh));
        let _ = self.quit_item.set_text(quit_label(zh));
    }
}

/// 原生这一侧要跟着配置走的几项
#[derive(Clone, PartialEq, Debug)]
struct Settings {
    zh: bool,
    theme: String,
    scheme: String,
    dock: bool,
}

impl Settings {
    fn from_config(cfg: &vitalsd::Config) -> Self {
        Self { zh: cfg.language == vitalsd::config::Language::Zh, theme: cfg.theme.clone(), scheme: cfg.color_scheme.clone(), dock: cfg.dock_icon }
    }

    fn from_json(cfg: &serde_json::Value) -> Option<Self> {
        Some(Self {
            zh: cfg["language"] == "zh",
            theme: cfg["theme"].as_str()?.to_string(),
            scheme: cfg["color_scheme"].as_str().unwrap_or("auto").to_string(),
            dock: cfg["dock_icon"].as_bool().unwrap_or(true),
        })
    }
}

/// 把配置落到原生这一侧：菜单的勾选和文字、窗口明暗和标题栏、Dock 图标。主线程调。
fn apply_settings(app: &AppHandle, settings: &Settings) {
    if let Some(menus) = app.try_state::<Menus>() {
        menus.sync(settings.zh, &settings.theme);
    }
    apply_theme_everywhere(app, &settings.theme, &settings.scheme);
    set_dock_icon_visible(app, settings.dock);
}

/// 点了外观 / 语言菜单里的某一项（两份菜单共用）
fn on_setting_menu(app: &AppHandle, id: &str) {
    let id = id.strip_prefix("tray:").unwrap_or(id);
    let patch = match id {
        "lang-en" => serde_json::json!({ "language": "en" }),
        "lang-zh" => serde_json::json!({ "language": "zh" }),
        _ => match id.strip_prefix("theme-") {
            Some(theme) => serde_json::json!({ "theme": theme }),
            None => return,
        },
    };
    // 以服务端保存后的结果为准；保存失败时菜单回到磁盘上的实际状态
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

// ---- 菜单栏面板（config.tray_popover，iStat 式）：点菜单栏图标弹出一个小窗，所有卡片排成一列 ----

const PANEL: &str = "panel";
/// 面板的大小（逻辑像素）；高度放不下时收到屏幕可用高度以内，里面自己滚动
const PANEL_W: f64 = 372.0;
const PANEL_H: f64 = 660.0;

/// 设置里开了面板没有（托盘线程每 2 秒同步一次）
static PANEL_ON: AtomicBool = AtomicBool::new(false);
/// 面板上一次因为失焦自动收起的时间。点图标收起面板时，系统先让面板失焦（已经收起），
/// 再把点击送到图标——不记下来的话这一下又会把它弹出来。
static PANEL_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// 面板窗口：无边框、透明（圆角由页面自己画）、浮在最上层、所有桌面可见。页面是同一个前端加 ?panel=1。
fn ensure_panel(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window(PANEL) {
        return Some(window);
    }
    // 服务还没起来时建出来的面板会停在一张加载失败的空白页上
    if !SERVER_READY.load(Ordering::Relaxed) {
        return None;
    }
    let url: tauri::Url = format!("http://127.0.0.1:{}/?panel=1&app=1&v={}", server_port(), vitalsd::BUILD_ID).parse().ok()?;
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
        // 面板里的“打开 / 退出”：页面导航到 /__panel/<动作>，在这里拦下来执行，页面留在原地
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
    let _ = window.set_theme(forced_appearance(&cfg.theme, &cfg.color_scheme));
    // 点到别处就收起
    let panel = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Focused(false) = event {
            let _ = panel.hide();
            *PANEL_HIDDEN_AT.lock().unwrap() = Some(std::time::Instant::now());
        }
    });
    Some(window)
}

/// 面板放在哪：贴在图标正下方、水平居中对齐图标，出了屏幕就往里收。全部是物理像素。
/// icon = (x, y, 宽, 高)，work = 所在屏幕的可用区域 (x, y, 宽, 高)。返回 (x, y, 宽, 高)。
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
    // 托盘给的是物理像素；万一是逻辑像素，按面板所在屏幕的缩放换算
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

// ---- 悬浮窗：只放几张图的小窗，一直在最前面（类似 Intel Power Gadget）。页面是同一个前端加 ?gauge=1 ----

const GAUGE: &str = "gauge";
/// 悬浮窗的大小（逻辑像素）。高度是默认四张图的高度；页面排好后会按实际卡片数再报一次（见 fit_gauge）
const GAUGE_W: f64 = 340.0;
const GAUGE_H: f64 = 548.0;
const GAUGE_MIN: (f64, f64) = (280.0, 180.0);

/// 悬浮窗放在哪：屏幕可用区域的右上角，留一点边。全部是物理像素。
/// work = 屏幕可用区域 (x, y, 宽, 高)，size = 窗口外框 (宽, 高)。返回左上角 (x, y)。
fn gauge_origin(work: (f64, f64, f64, f64), size: (f64, f64), scale: f64) -> (f64, f64) {
    let margin = 20.0 * scale;
    let x = (work.0 + work.2 - size.0 - margin).max(work.0);
    let y = (work.1 + margin).min((work.1 + work.3 - size.1).max(work.1));
    (x, y)
}

/// 页面报上来的内容高度（逻辑像素）→ 窗口内容区该多高：不小于最小高度，不超过屏幕可用高度（留出标题栏和边）
fn gauge_height(wanted: f64, work_height: f64) -> f64 {
    let most = (work_height - 80.0).max(GAUGE_MIN.1);
    wanted.clamp(GAUGE_MIN.1, most)
}

fn ensure_gauge(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window(GAUGE) {
        return Some(window);
    }
    if !SERVER_READY.load(Ordering::Relaxed) {
        return None;
    }
    let url: tauri::Url = format!("http://127.0.0.1:{}/?gauge=1&app=1&v={}", server_port(), vitalsd::BUILD_ID).parse().ok()?;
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
    // 右上角：跟主窗口在同一块屏幕上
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
    // 系统在深色 / 浅色之间切换时标题栏底色跟着换
    let handle = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::ThemeChanged(appearance) = event {
            let theme = WINDOW_THEME.lock().unwrap().clone();
            paint_title_bar(&handle, &theme, Some(*appearance));
        }
    });
    Some(window)
}

/// 切到悬浮窗：主窗口收起（完整界面换成这几张图），悬浮窗浮到最前面
fn show_gauge(app: &AppHandle) {
    let Some(window) = ensure_gauge(app) else { return };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// 页面排好后报上来它的内容有多高：窗口高度跟着卡片数走（宽度不动，用户拖宽了就保持）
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

/// 页面交给原生一侧的动作：页面导航到 /__panel/<动作>，被拦下来后到这里执行（页面留在原地）。
///   open / full → 回到主窗口（full 同时收起悬浮窗）；gauge → 切到悬浮窗；quit → 退出；
///   size/<高度> → 悬浮窗按内容高度调整（只认悬浮窗自己报的）。
fn run_page_action(app: &AppHandle, from: &str, action: &str) {
    // 面板里的按钮：先把面板收起来
    if from == PANEL {
        if let Some(panel) = app.get_webview_window(PANEL) {
            let _ = panel.hide();
        }
    }
    match action {
        "open" => show_main(app),
        "quit" => app.exit(0),
        "gauge" => show_gauge(app),
        "full" => {
            if let Some(gauge) = app.get_webview_window(GAUGE) {
                let _ = gauge.hide();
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

/// 在导航回调里收到动作时用这个，不能当场执行：回调是在主线程上、Tauri 拿着插件表的锁调进来的，
/// 而建窗口（第一次切到悬浮窗）也要拿这把锁——当场建就是主线程自己等自己，整个 App 卡死
///（2026-12-30 用户点悬浮窗按钮后卡住，就是这个）。`run_on_main_thread` 在主线程上调用时是立刻执行的，
/// 所以从另一个线程把它排进事件循环，等回调返回、锁放开之后再做。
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

pub fn run() {
    tauri::Builder::default()
        // 页面 → 原生的动作（见 run_page_action）。主窗口是 tauri.conf.json 建的，没法单独挂导航回调，
        // 所以用一个插件在所有窗口上统一拦 /__panel/<动作>。
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("vitals-actions")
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
            // 进程内启动 vitalsd server（同一 axum 实例）+ 崩溃自愈 supervise 循环
            // （ROADMAP 追加 E：内嵌 server 崩了重启而非留一个死端口）
            let port = server_port();
            std::thread::spawn(move || {
                loop {
                    let opts = vitalsd::ServeOpts { port, lan: false, bind: None, token: None, require_token: false };
                    match vitalsd::run_serve(opts) {
                        Ok(()) => break, // ctrl_c 正常退出 → 整个 app 也在退
                        Err(e) => {
                            *SERVER_ERROR.lock().unwrap() = Some(e.to_string());
                            eprintln!("vitalsd server error: {} — restart in 2s", e);
                            std::thread::sleep(std::time::Duration::from_secs(2));
                        }
                    }
                }
            });
            // 不在这里等服务：以前主线程最多在这儿卡 30 秒（期间没有窗口、没有菜单栏图标），
            // 30 秒还没好就照样导航，页面加载失败后是一张不会自己重试的空白页——新机器上第一次打开
            // 就是这个样子。现在窗口先显示包内的启动页（tauri.conf.json 里的 splash.html），
            // 后台线程等服务能回答请求了再导航过去，见 open_when_server_is_ready。
            let cfg = vitalsd::Config::load();
            let zh = cfg.language == vitalsd::config::Language::Zh;
            let handle = app.handle().clone();
            // 菜单栏图标的右键菜单：打开 / 外观 / 语言 / 退出。外观和语言在这里也放一份，
            // 因为 Dock 图标关掉以后 App 没有自己的菜单栏菜单了。
            let open_item = MenuItem::with_id(app, "open", open_label(zh), true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", quit_label(zh), true, None::<&str>)?;
            let tray_set = menu_set(&handle, "tray:", zh, &cfg.theme)?;
            let menu = Menu::with_items(app, &[
                &open_item,
                &PredefinedMenuItem::separator(app)?,
                &tray_set.appearance,
                &tray_set.language,
                &PredefinedMenuItem::separator(app)?,
                &quit_item,
            ])?;

            // App 自己的菜单栏：保留系统的编辑 / 窗口 / 帮助菜单和快捷键，语言和外观排在最后面
            //（用户反馈 2026-12-30：不要放在最前面）
            let app_set = menu_set(&handle, "", zh, &cfg.theme)?;
            let main_menu = Menu::default(app.handle())?;
            main_menu.append(&app_set.language)?;
            main_menu.append(&app_set.appearance)?;
            app.set_menu(main_menu)?;
            app.manage(Menus { open_item, quit_item, sets: vec![app_set, tray_set] });

            if let Some(window) = app.get_webview_window("main") {
                apply_window_theme(&window, &cfg.theme, &cfg.color_scheme);
                // 系统在深色 / 浅色之间切换时，标题栏底色和 Dock 图标跟着换
                let handle = window.clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::ThemeChanged(appearance) => {
                        let theme = WINDOW_THEME.lock().unwrap().clone();
                        paint_title_bar(&handle, &theme, Some(*appearance));
                        refresh_dock_icon(handle.app_handle());
                    }
                    // 菜单栏面板开着、或者 Dock 图标关着时，App 常驻在菜单栏：关主窗口只是收起来。
                    // （否则窗口被销毁，“打开 Vitals”就再也叫不出主窗口。）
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
                // 菜单栏图标菜单里的项（tray: 开头、打开、退出）由托盘自己的回调处理
                let id = event.id.as_ref();
                if !id.starts_with("tray:") {
                    on_setting_menu(app, id);
                }
            });

            let tray_icon = tauri::image::Image::from_bytes(TRAY_ICON_PNG)?;
            let tray = TrayIconBuilder::with_id("vitals-tray")
                .icon_templated(tray_icon)
                .menu(&menu)
                // 面板开着：左键弹面板，右键仍是“打开 / 退出”菜单；关着：左右键都是菜单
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

            // 托盘快速读数（R2.1 功能 #3，iStat 式）：菜单栏文字 "CPU 42% · MEM 18G"，2s 刷新。
            // 用户反馈 2026-12-29：默认关（只留图标），设置（About）里开 config.tray_readout。
            {
                let tray2 = tray.clone(); // TrayIcon: Clone
                let handle = app.handle().clone();
                // 启动时就按配置来，不等第一轮轮询
                PANEL_ON.store(cfg.tray_popover, Ordering::Relaxed);
                let startup = Settings::from_config(&cfg);
                std::thread::spawn(move || {
                    let mut last = String::new();
                    let mut readout_on: Option<bool> = None;
                    // 面板窗口要等服务就绪才建（open_when_server_is_ready），这里从“还没建”算起
                    let mut panel_on = false;
                    let mut applied = startup.clone();
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let config = http("GET", "/api/v1/config", None)
                            .ok()
                            .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok());
                        // 设置页里改了明暗模式 / Dock 图标（或别处改了风格、语言）：原生这一侧跟上
                        if let Some(settings) = config.as_ref().and_then(Settings::from_json) {
                            if settings != applied {
                                applied = settings.clone();
                                let handle2 = handle.clone();
                                let _ = handle.run_on_main_thread(move || apply_settings(&handle2, &settings));
                            }
                        }
                        // 设置里开 / 关了菜单栏面板：提前把窗口建好（第一次点就有内容），关掉时销毁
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

            // 双击打开 App 马上就有窗口（先是启动页），不再是“只多了一个菜单栏图标”。
            // 开机自启（LaunchAgent 用 `--serve` 启动这个可执行文件）时不弹窗口，留在菜单栏。
            if !std::env::args().any(|arg| arg == "--serve") {
                show_main(app.handle());
            }
            open_when_server_is_ready(app.handle().clone(), port, zh);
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
            // 点 Dock 图标：把主窗口叫出来
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

/// 服务还没就绪时是哪种情况
#[derive(Clone, Copy, PartialEq, Debug)]
enum Startup {
    /// 端口上还没有东西在听：服务在启动
    Starting,
    /// 端口连得上，但回答的不是 Vitals：被别的程序占了（服务端每秒重试一次绑定）
    PortBusy,
}

/// 启动页上的说明。`waited` 是已经等的秒数，`error` 是服务最近一次启动失败的原因。前几秒什么都不写。
fn startup_status(state: Startup, waited: u64, error: Option<&str>, port: u16, zh: bool) -> String {
    match (error, state) {
        (Some(err), _) if zh => format!("本机服务启动失败：{err}。每 2 秒重试一次。"),
        (Some(err), _) => format!("The local service could not start: {err}. Retrying every 2 seconds."),
        (None, _) if waited < 4 => String::new(),
        (None, Startup::PortBusy) if zh => format!("端口 {port} 正被另一个程序占用，Vitals 在等它空出来。退出那个程序后这里会自动继续。"),
        (None, Startup::PortBusy) => format!("Port {port} is in use by another program. Vitals continues as soon as it is free."),
        (None, Startup::Starting) if zh => format!("本机服务还在启动，已等待 {waited} 秒。"),
        (None, Startup::Starting) => format!("The local service is still starting ({waited} s)."),
    }
}

/// 后台等进程内的服务能回答请求，再把主窗口从启动页导航到真正的界面；没有时限，等多久都不会留下死页面。
fn open_when_server_is_ready(app: AppHandle, port: u16, zh: bool) {
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut shown = String::new();
        loop {
            // 回答的得是 Vitals 自己（端口被别的程序占着时，能连上不等于就绪）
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
            let status = startup_status(state, started.elapsed().as_secs(), error.as_deref(), port, zh);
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
            // 导航到实际端口 + 缓存粉碎查询串。WKWebView 用持久 data store，旧 index.html
            // 曾被缓存为 max-age=3600（fresh），重启 app 仍从缓存喂旧前端。
            // 每次构建 BUILD_ID 变 → URL 变 → 缓存未命中 → 拉新 index.html（no-store）→ 新哈希 JS。
            if let Some(window) = handle.get_webview_window("main") {
                let url: tauri::Url = format!("http://127.0.0.1:{}/?app=1&v={}", port, vitalsd::BUILD_ID).parse().expect("valid url");
                // 留一行启动记录：以后再有“打开是空白”的反馈，日志里能看出等了多久、从哪一页切过去的
                let from = window.url().map(|u| u.to_string()).unwrap_or_default();
                eprintln!("Vitals: service ready after {:.1}s, main window {from} -> {url}", started.elapsed().as_secs_f64());
                let _ = window.navigate(url);
            }
            // 设置里开着菜单栏面板：现在建，第一次点图标就有内容
            if PANEL_ON.load(Ordering::Relaxed) {
                ensure_panel(&handle);
            }
            // `--gauge`：启动后直接是悬浮窗（主窗口收着），不用先开完整界面再点按钮
            if std::env::args().any(|arg| arg == "--gauge") {
                show_gauge(&handle);
            }
            replay_test_actions(&handle);
        });
    });
}

/// 测试用：`VITALS_TEST_ACTIONS=gauge,full,panel:gauge` 让页面自己依次“点”这些按钮——每隔 3 秒在对应窗口的
/// 页面里导航到 /__panel/<动作>，和真的点按钮走的是同一条路（页面导航 → 导航回调 → run_page_action）。
/// 每一项是 `动作` 或 `窗口:动作`；不写窗口时，“完整界面”（full）算悬浮窗里的按钮，其余算主窗口里的。
/// 没有辅助功能权限点不了按钮的环境里，用它验证这条路不会卡住（见 TEST-PLAN T11-16）。平时不设这个变量。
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
    fn appearance_menu_lists_the_themes_in_the_agreed_order() {
        let order: Vec<&str> = THEMES.iter().map(|(id, _, _)| *id).collect();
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
        // 2x 屏，可用区域从菜单栏下面开始
        let work = (0.0, 50.0, 3024.0, 1850.0);
        assert_eq!(gauge_origin(work, (680.0, 1150.0), 2.0), (3024.0 - 680.0 - 40.0, 90.0));
        // 第二块屏在右边
        assert_eq!(gauge_origin((3024.0, 0.0, 1920.0, 1080.0), (340.0, 580.0), 1.0), (3024.0 + 1920.0 - 340.0 - 20.0, 20.0));
        // 窗口比屏幕还高、还宽：贴着左上角，不跑到屏幕外面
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
    fn every_theme_has_its_own_dock_icon() {
        let png = [0x89, b'P', b'N', b'G'];
        let mut seen = std::collections::HashSet::new();
        for (id, _, _) in THEMES {
            assert!(DOCK_ICONS.iter().any(|(name, _, _)| *name == id), "{id} has no Dock icon");
            for dark in [true, false] {
                let icon = dock_icon_png(id, dark);
                assert_eq!(icon[..4], png, "{id}: not a PNG");
                seen.insert(icon.as_ptr());
            }
        }
        // 五套风格各有明暗两张，樱花粉只有一张
        assert_eq!(seen.len(), 11);
        assert_eq!(dock_icon_png("no such theme", true).as_ptr(), dock_icon_png("classic", true).as_ptr());
    }

    #[test]
    fn native_settings_are_read_from_the_config_json() {
        let cfg = serde_json::json!({ "language": "zh", "theme": "skeuo", "color_scheme": "dark", "dock_icon": false });
        assert_eq!(
            Settings::from_json(&cfg),
            Some(Settings { zh: true, theme: "skeuo".into(), scheme: "dark".into(), dock: false })
        );
        // 老版本服务的回包里没有新字段：跟随系统、显示 Dock 图标
        let old = serde_json::json!({ "language": "en", "theme": "glass" });
        assert_eq!(
            Settings::from_json(&old),
            Some(Settings { zh: false, theme: "glass".into(), scheme: "auto".into(), dock: true })
        );
        assert_eq!(Settings::from_json(&serde_json::json!({ "error": "busy" })), None);
    }

    // 2x 屏：菜单栏高 48（物理像素），可用区域从 y=50 开始
    const WORK: (f64, f64, f64, f64) = (0.0, 50.0, 3456.0, 2100.0);

    #[test]
    fn startup_page_stays_quiet_at_first_then_says_why_it_is_waiting() {
        assert_eq!(startup_status(Startup::Starting, 2, None, 8787, false), "");
        assert_eq!(startup_status(Startup::PortBusy, 2, None, 8787, true), "");
        assert!(startup_status(Startup::Starting, 12, None, 8787, false).contains("12 s"));
        assert!(startup_status(Startup::Starting, 12, None, 8787, true).contains("12 秒"));
        assert!(startup_status(Startup::PortBusy, 12, None, 8787, false).contains("Port 8787 is in use"));
        assert!(startup_status(Startup::PortBusy, 12, None, 8787, true).contains("端口 8787"));
        // 服务报了错：马上显示，不等
        assert!(startup_status(Startup::Starting, 0, Some("disk full"), 8787, false).contains("disk full"));
        assert!(startup_status(Startup::PortBusy, 0, Some("磁盘已满"), 8787, true).contains("磁盘已满"));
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
