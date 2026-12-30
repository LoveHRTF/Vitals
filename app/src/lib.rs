//! Vitals.app Tauri 2 shell：窗口 + 菜单栏托盘 + LAN 开关 + 开机自启。
//! server 就是进程内同一个 vitalsd axum 实例（DESIGN §3 关键决策：单二进制双壳）。

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

// 托盘图标：template 风格（系统按明暗菜单栏自动着色），44×44 透明底黑色心电 glyph。
const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

static LAN_ON: AtomicBool = AtomicBool::new(false);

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

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // 进程内启动 vitalsd server（同一 axum 实例）+ 崩溃自愈 supervise 循环
            // （ROADMAP 追加 E：内嵌 server 崩了重启而非留一个死端口）
            let port = server_port();
            std::thread::spawn(move || {
                loop {
                    let opts = vitalsd::ServeOpts { port, lan: false, bind: None, token: None };
                    match vitalsd::run_serve(opts) {
                        Ok(()) => break, // ctrl_c 正常退出 → 整个 app 也在退
                        Err(e) => {
                            eprintln!("vitalsd server error: {} — restart in 2s", e);
                            std::thread::sleep(std::time::Duration::from_secs(2));
                        }
                    }
                }
            });
            // 等 server 端口就绪再导航。R2 起 device_info() 含 system_profiler SPUSBDataType /
            // tmutil / fdesetup / SPHardwareDataType，首包要 6-12s；旧的固定 sleep 600ms 导航
            // 必然 connection refused → WKWebView 白屏且不自动重试（用户见纯白主界面）。
            {
                use std::net::{SocketAddr, TcpStream};
                let addr: SocketAddr = format!("127.0.0.1:{}", port).parse().expect("valid addr");
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                loop {
                    if TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(300)).is_ok() {
                        break;
                    }
                    if std::time::Instant::now() > deadline {
                        break; // 30s 还没起来也导航，让 webview 自己撞错误页
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
            }

            // 导航到实际端口 + 缓存粉碎查询串。WKWebView 用持久 data store，旧 index.html
            // 曾被缓存为 max-age=3600（fresh），重启 app 仍从缓存喂旧前端——这就是"只有 CPU
            // 每秒刷新、其余卡停在旧 snapshot"的根因（旧 bundle 里只有 CPU 走 1Hz WS 帧）。
            // 每次构建 BUILD_ID 变 → URL 变 → 缓存未命中 → 拉新 index.html（no-store）→ 新哈希 JS。
            if let Some(w) = app.get_webview_window("main") {
                let url: tauri::Url = format!("http://127.0.0.1:{}/?v={}", port, vitalsd::BUILD_ID).parse().expect("valid url");
                let _ = w.navigate(url);
            }

            let zh = vitalsd::Config::load().language == vitalsd::config::Language::Zh;
            let open_item = MenuItem::with_id(app, "open", if zh { "打开 Vitals" } else { "Open Vitals" }, true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", if zh { "退出" } else { "Quit Vitals" }, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &sep, &quit_item])?;

            // Keep the native Edit, Window and Help menus and their system shortcuts.
            let english = CheckMenuItem::with_id(app, "lang-en", "English", true, !zh, None::<&str>)?;
            let chinese = CheckMenuItem::with_id(app, "lang-zh", "简体中文", true, zh, None::<&str>)?;
            let language = Submenu::with_items(app, "Language / 语言", true, &[&english, &chinese])?;
            let main_menu = Menu::default(app.handle())?;
            main_menu.insert(&language, 1)?;
            app.set_menu(main_menu)?;
            app.on_menu_event(move |app, event| {
                let code = match event.id.as_ref() {
                    "lang-en" => "en",
                    "lang-zh" => "zh",
                    _ => return,
                };
                let updated = set_config(serde_json::json!({ "language": code }));
                let zh = match updated {
                    Ok(cfg) => cfg["language"] == "zh",
                    Err(err) => {
                        eprintln!("Could not change language: {err}");
                        vitalsd::Config::load().language == vitalsd::config::Language::Zh
                    }
                };
                let _ = english.set_checked(!zh);
                let _ = chinese.set_checked(zh);
                let _ = open_item.set_text(if zh { "打开 Vitals" } else { "Open Vitals" });
                let _ = quit_item.set_text(if zh { "退出" } else { "Quit Vitals" });
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new Event('vitals-language'))");
                }
            });

            let tray_icon = tauri::image::Image::from_bytes(TRAY_ICON_PNG)?;
            let tray = TrayIconBuilder::with_id("vitals-tray")
                .icon_templated(tray_icon)
                .menu(&menu)
                .tooltip("Vitals")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // 托盘快速读数（R2.1 功能 #3，iStat 式）：菜单栏文字 "CPU 42% · MEM 18G"，2s 刷新。
            // 用户反馈 2026-12-29：默认关（只留图标），设置（About）里开 config.tray_readout。
            {
                let tray2 = tray.clone(); // TrayIcon: Clone
                std::thread::spawn(move || {
                    let mut last = String::new();
                    let mut readout_on: Option<bool> = None;
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let on = http("GET", "/api/v1/config", None)
                            .ok()
                            .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
                            .and_then(|v| v["tray_readout"].as_bool());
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

            // 初始窗口隐藏，托盘打开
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}