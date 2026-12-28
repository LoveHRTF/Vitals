//! 5min @1Hz 内存 ring buffer：驱动 sparkline 与 snapshot.history（DESIGN §3）。

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;

use crate::types::Frame;

pub const RING_CAP: usize = 300; // 5min @ 1Hz

pub struct Ring {
    frames: Mutex<VecDeque<Frame>>,
}

impl Ring {
    pub fn new() -> Self {
        Self { frames: Mutex::new(VecDeque::with_capacity(RING_CAP)) }
    }

    pub fn push(&self, f: Frame) {
        let mut g = self.frames.lock().unwrap();
        if g.len() >= RING_CAP {
            g.pop_front();
        }
        g.push_back(f);
    }

    pub fn len(&self) -> usize {
        self.frames.lock().unwrap().len()
    }

    /// 取最近 window_s 秒的帧（按 ts_ms 过滤）
    fn recent(&self, window_s: u64) -> Vec<Frame> {
        let g = self.frames.lock().unwrap();
        if g.is_empty() {
            return Vec::new();
        }
        let cutoff = g.back().unwrap().ts_ms - (window_s as i64) * 1000;
        g.iter().filter(|f| f.ts_ms >= cutoff).cloned().collect()
    }

    /// snapshot.history：指定序列名 → 值数组。序列名与 /api/v1/history 一致。
    pub fn series(&self, window_s: u64, names: &[&str]) -> BTreeMap<String, Vec<f64>> {
        let frames = self.recent(window_s);
        let mut out = BTreeMap::new();
        for name in names {
            out.insert(name.to_string(), extract_series(&frames, name));
        }
        out
    }
}

/// 从帧序列提取一个指标序列
pub fn extract_series(frames: &[Frame], name: &str) -> Vec<f64> {
    frames
        .iter()
        .map(|f| frame_value(f, name))
        .collect()
}

fn frame_value(f: &Frame, name: &str) -> f64 {
    match name {
        "cpu.util" => f.cpu.util,
        "cpu.p_residency" => f.cpu.p_residency,
        "cpu.e_residency" => f.cpu.e_residency,
        "cpu.package_w" => f.cpu.package_w.unwrap_or(f64::NAN),
        "cpu.temp_c" => f.cpu.temp_c.unwrap_or(f64::NAN),
        "gpu.util" => f.gpu.util.unwrap_or(f64::NAN),
        "gpu.power_w" => f.gpu.power_w.unwrap_or(f64::NAN),
        "gpu.temp_c" => f.gpu.temp_c.unwrap_or(f64::NAN),
        "ane.util" => f.ane.util.unwrap_or(f64::NAN),
        "ane.power_w" => f.ane.power_w.unwrap_or(f64::NAN),
        "mem.used_gb" => f.mem.used_gb,
        "mem.swap_gb" => f.mem.swap_gb,
        "mem.compressed_gb" => f.mem.compressed_gb,
        "mem.pressure" => match f.mem.pressure.as_str() {
            "normal" => 0.0,
            "warn" => 1.0,
            "critical" => 2.0,
            _ => f64::NAN,
        },
        "disk.read_mbs" => f.disk.read_mbs,
        "disk.write_mbs" => f.disk.write_mbs,
        "net.rx_mbs" => f.net.values().map(|i| i.rx_mbs).sum(),
        "net.tx_mbs" => f.net.values().map(|i| i.tx_mbs).sum(),
        "batt.pct" => f.battery.as_ref().and_then(|b| b.pct).unwrap_or(f64::NAN),
        "batt.charging" => f.battery.as_ref().map(|b| if b.charging { 1.0 } else { 0.0 }).unwrap_or(f64::NAN),
        "fan.rpm" => f.fans.first().map(|x| x.rpm as f64).unwrap_or(f64::NAN),
        "self.cpu_pct" => f.selfmon.cpu_pct,
        "self.rss_mb" => f.selfmon.rss_mb,
        _ => {
            if let Some(idx) = name.strip_prefix("cpu.core.") {
                if let Ok(i) = idx.parse::<usize>() {
                    return f.cpu.per_core.get(i).copied().unwrap_or(f64::NAN);
                }
            }
            if let Some(tname) = name.strip_prefix("temp.") {
                return f.temps.iter().find(|t| t.name == tname).map(|t| t.temp_c).unwrap_or(f64::NAN);
            }
            f64::NAN
        }
    }
}

/// snapshot.history 默认序列（sparkline 用）
pub const DEFAULT_SERIES: &[&str] = &[
    "cpu.util",
    "cpu.temp_c",
    "gpu.power_w",
    "ane.power_w",
    "mem.used_gb",
    "mem.pressure",
    "disk.read_mbs",
    "disk.write_mbs",
    "net.rx_mbs",
    "net.tx_mbs",
    "batt.pct",
    "fan.rpm",
    "cpu.package_w",
    "gpu.util",
    "gpu.temp_c",
    "ane.util",
];