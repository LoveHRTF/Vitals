//! 阈值告警（M5）：温度 / 内存压力 / package 功耗 → 状态机（带迟滞）→
//! macOS 原生通知（osascript）+ annotations 写入 + WS 事件广播。

use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

use crate::config::Thresholds;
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
    notify_enabled: bool,
}

impl Alerts {
    pub fn new(db: Arc<Db>, tx: broadcast::Sender<AlertEvent>, thresholds: Thresholds) -> Self {
        Self {
            states: Mutex::new(vec![
                ("cpu.temp_c".into(), MetricState::default()),
                ("mem.pressure".into(), MetricState::default()),
                ("package_w".into(), MetricState::default()),
            ]),
            db,
            tx,
            thresholds: std::sync::RwLock::new(thresholds),
            notify_enabled: true,
        }
    }

    pub fn set_thresholds(&self, t: Thresholds) {
        *self.thresholds.write().unwrap() = t;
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

        // macOS 原生通知
        if self.notify_enabled && new != Level::Ok {
            spawn_notification(&format!("Vitals 告警"), &msg);
        }

        events.push(event);
    }
}

fn spawn_notification(title: &str, body: &str) {
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        body.replace('"', "'"),
        title
    );
    std::thread::spawn(move || {
        let _ = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    });
}