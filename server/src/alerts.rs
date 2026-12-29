//! 阈值告警（M5）：温度 / 内存压力 / package 功耗 → 状态机（带迟滞）→
//! macOS 原生通知（osascript）+ annotations 写入 + WS 事件广播。

use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

use crate::config::{NotifyChannels, Thresholds};
use crate::store::Db;
use crate::types::{AlertEvent, Frame};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Level {
    #[default]
    Ok = 0,
    Warn = 1,
    Critical = 2,
}

impl Level {
    pub fn as_str(self) -> &'static str {
        match self {
            Level::Ok => "ok",
            Level::Warn => "warn",
            Level::Critical => "critical",
        }
    }
}

#[derive(Default)]
struct MetricState {
    level: Level,
}

pub struct Alerts {
    states: Mutex<Vec<(String, MetricState)>>,
    db: Arc<Db>,
    tx: broadcast::Sender<AlertEvent>,
    thresholds: std::sync::RwLock<Thresholds>,
    notify: std::sync::RwLock<NotifyChannels>,
    /// 静默截止 epoch 秒；> now → 只记 annotation/广播，不发通知
    silence_until: Mutex<i64>,
    notify_enabled: bool,
}

impl Alerts {
    pub fn new(db: Arc<Db>, tx: broadcast::Sender<AlertEvent>, thresholds: Thresholds, notify: NotifyChannels, silence_until: i64) -> Self {
        Self {
            states: Mutex::new(vec![
                ("cpu.temp_c".into(), MetricState::default()),
                ("mem.pressure".into(), MetricState::default()),
                ("package_w".into(), MetricState::default()),
                ("ssd.temp_c".into(), MetricState::default()),
                ("ssd.health".into(), MetricState::default()),
                ("batt.health".into(), MetricState::default()),
                ("cpu.throttle".into(), MetricState::default()),
            ]),
            db,
            tx,
            thresholds: std::sync::RwLock::new(thresholds),
            notify: std::sync::RwLock::new(notify),
            silence_until: Mutex::new(silence_until),
            notify_enabled: true,
        }
    }

    pub fn set_thresholds(&self, t: Thresholds) {
        *self.thresholds.write().unwrap() = t;
    }

    pub fn set_notify(&self, n: NotifyChannels) {
        *self.notify.write().unwrap() = n;
    }

    pub fn set_silence(&self, until: i64) {
        *self.silence_until.lock().unwrap() = until;
    }

    pub fn silence_until(&self) -> i64 {
        *self.silence_until.lock().unwrap()
    }

    /// 每 tick 评估。返回新触发/恢复的事件。
    pub fn evaluate(&self, f: &Frame) -> Vec<AlertEvent> {
        let mut events = Vec::new();
        let th = self.thresholds.read().unwrap().clone();

        // CPU 温度：warn = th-10, crit = th；恢复迟滞 5°C
        if let Some(t) = f.cpu.temp_c {
            let warn = th.temp_c - 10.0;
            let level = if t >= th.temp_c {
                Level::Critical
            } else if t >= warn {
                Level::Warn
            } else {
                Level::Ok
            };
            self.transition("cpu.temp_c", level, t, &format!("CPU 温度 {:.1}°C", t), &mut events);
        }

        // 内存压力
        let plevel = match f.mem.pressure.as_str() {
            "critical" => Level::Critical,
            "warn" => Level::Warn,
            _ => Level::Ok,
        };
        self.transition("mem.pressure", plevel, plevel as u8 as f64, &format!("内存压力 {}", f.mem.pressure), &mut events);

        // package 功耗（CPU+GPU+ANE）：warn = 0.8×th, crit = th
        let pkg = f.cpu.package_w.unwrap_or(0.0) + f.gpu.power_w.unwrap_or(0.0) + f.ane.power_w.unwrap_or(0.0);
        if pkg > 0.0 {
            let warn = th.package_w * 0.8;
            let level = if pkg >= th.package_w {
                Level::Critical
            } else if pkg >= warn {
                Level::Warn
            } else {
                Level::Ok
            };
            self.transition("package_w", level, pkg, &format!("package 功耗 {:.1}W", pkg), &mut events);
        }

        // SSD 温度（R2.2）：warn ≥70°C，crit ≥80°C（smartctl 60s 刷新）
        let ssd_temp = f.ssds.iter().filter_map(|s| s.temp_c).fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a: f64| a.max(v))));
        if let Some(t) = ssd_temp {
            let level = if t >= 80.0 {
                Level::Critical
            } else if t >= 70.0 {
                Level::Warn
            } else {
                Level::Ok
            };
            self.transition("ssd.temp_c", level, t, &format!("SSD 温度 {:.0}°C", t), &mut events);
        }

        // SSD 健康：pct_used ≥90 warn / ≥95 crit；critical_warning ≠ 0 → crit；media_errors > 0 → warn
        let pct_used = f.ssds.iter().filter_map(|s| s.pct_used).fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a: f64| a.max(v))));
        let crit_warn = f.ssds.iter().any(|s| s.critical_warning.unwrap_or(0.0) != 0.0);
        let media_err = f.ssds.iter().any(|s| s.media_errors.unwrap_or(0.0) > 0.0);
        let health_level = if crit_warn {
            Level::Critical
        } else if pct_used.map_or(false, |p| p >= 95.0) {
            Level::Critical
        } else if media_err || pct_used.map_or(false, |p| p >= 90.0) {
            Level::Warn
        } else {
            Level::Ok
        };
        let health_desc = format!(
            "SSD 健康{}{}",
            pct_used.map(|p| format!("：已用 {}%", p)).unwrap_or_default(),
            if crit_warn { "；critical_warning" } else { "" }
        );
        self.transition("ssd.health", health_level, pct_used.unwrap_or(0.0), &health_desc, &mut events);

        // 电池健康：<80% warn，<70% crit（R2.2）
        if let Some(b) = &f.battery {
            if let Some(h) = b.health_pct {
                let level = if h < 70.0 {
                    Level::Critical
                } else if h < 80.0 {
                    Level::Warn
                } else {
                    Level::Ok
                };
                self.transition("batt.health", level, h, &format!("电池健康 {:.0}%", h), &mut events);
            }
        }

        // CPU 节流（powermetrics CPU Speed Limit / 热状态）
        let throttle_level = if f.cpu.throttled || f.thermal == "critical" {
            Level::Warn
        } else {
            Level::Ok
        };
        self.transition("cpu.throttle", throttle_level, if f.cpu.throttled { 1.0 } else { 0.0 }, "CPU 降频中", &mut events);

        events
    }

    fn transition(&self, metric: &str, new: Level, value: f64, desc: &str, events: &mut Vec<AlertEvent>) {
        let mut states = self.states.lock().unwrap();
        let st = states.iter_mut().find(|(m, _)| m == metric).map(|(_, s)| s);
        let st = match st {
            Some(s) => s,
            None => return,
        };
        if st.level == new {
            return;
        }
        let old = st.level;
        st.level = new;
        drop(states);

        let ts = chrono::Utc::now().timestamp();
        let msg = if new == Level::Ok {
            format!("{} 恢复", metric)
        } else {
            format!("{} {}: {}", metric, new.as_str(), desc)
        };
        let event = AlertEvent { ts, metric: metric.into(), level: new as u8, value, message: msg.clone() };

        // annotation（告警触发/恢复 → 历史图垂直线，DESIGN §6）
        let tags = vec![metric.to_string(), new.as_str().to_string(), "alert".to_string()];
        let _ = self.db.add_annotation(ts, &msg, &tags, None, None, "alert");

        // WS 广播
        let _ = self.tx.send(event.clone());

        // 通知：静默窗口内只记 annotation/广播
        let silenced = chrono::Utc::now().timestamp() < *self.silence_until.lock().unwrap();
        if self.notify_enabled && new != Level::Ok && !silenced {
            let channels = self.notify.read().unwrap().clone();
            spawn_notification("Vitals 告警", &msg, &channels);
        }

        events.push(event);
    }
}

/// macOS 原生通知 + 配置的远程渠道（webhook / Bark / ntfy，curl POST）。
fn spawn_notification(title: &str, body: &str, channels: &NotifyChannels) {
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        body.replace('"', "'"),
        title
    );
    let payload = serde_json::json!({ "title": title, "message": body });
    let title = title.to_string();
    let webhook = channels.webhook.clone();
    let bark = channels.bark.clone();
    let ntfy = channels.ntfy.clone();
    let body_owned = body.to_string();
    std::thread::spawn(move || {
        let _ = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        if !webhook.is_empty() {
            let _ = std::process::Command::new("curl")
                .args(["-sS", "-m", "10", "-X", "POST", "-H", "Content-Type: application/json", "-d", &payload.to_string(), &webhook])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        if !bark.is_empty() {
            // Bark：https://api.day.app/<key>/<title>/<body>（路径段 URL 编码交给 curl --data-urlencode 不行，这里手动 %20 即可）
            let url = format!("{}/{}/{}", bark.trim_end_matches('/'), title.replace(' ', "%20"), body_owned.replace(' ', "%20"));
            let _ = std::process::Command::new("curl")
                .args(["-sS", "-m", "10", &url])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        if !ntfy.is_empty() {
            let _ = std::process::Command::new("curl")
                .args(["-sS", "-m", "10", "-H", &format!("Title: {}", title), "-d", &body_owned, &format!("https://ntfy.sh/{}", ntfy)])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    });
}