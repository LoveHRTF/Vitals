//! In-memory ring buffer, the last 5 minutes (300 frames at most): feeds the sparklines and `snapshot.history`.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;

use crate::types::Snapshot;

pub const RING_CAP: usize = 300; // 5 min at the shortest interval

/// Only the columns exposed by snapshot.history belong here. The database and live
/// stream consume the complete sample, including all the individual sensor names.
struct HistoryRow {
    ts_ms: i64,
    values: [f64; DEFAULT_SERIES.len()],
    disks: Vec<(String, [f64; 2])>,
    fans: [f64; 8],
}

pub struct Ring {
    frames: Mutex<VecDeque<HistoryRow>>,
}

impl Ring {
    pub fn new() -> Self {
        Self { frames: Mutex::new(VecDeque::new()) }
    }

    pub fn push(&self, f: &Snapshot) {
        let row = HistoryRow {
            ts_ms: f.ts_ms,
            values: std::array::from_fn(|i| frame_value(f, DEFAULT_SERIES[i])),
            disks: f.disk.devices.iter().map(|d| (d.name.clone(), [d.read_mbs, d.write_mbs])).collect(),
            fans: std::array::from_fn(|i| fan_value(f, i)),
        };
        let mut g = self.frames.lock().unwrap();
        if g.back().is_some_and(|last| last.ts_ms > f.ts_ms) {
            g.clear(); // the wall clock moved backwards
        }
        let cutoff = f.ts_ms.saturating_sub(300_000);
        while g.len() >= RING_CAP || g.front().is_some_and(|old| old.ts_ms < cutoff) {
            g.pop_front();
        }
        g.push_back(row);
    }

    pub fn len(&self) -> usize {
        self.frames.lock().unwrap().len()
    }

    /// Read a consistent window without cloning a frame for each stored sample.
    pub fn series(&self, window_s: u64, names: &[&str]) -> BTreeMap<String, Vec<f64>> {
        let g = self.frames.lock().unwrap();
        let cutoff = g.back().map_or(0, |f| f.ts_ms - window_s.min(300) as i64 * 1000);
        let start = g.partition_point(|f| f.ts_ms < cutoff);
        let mut out = BTreeMap::new();
        for &name in names {
            let rows = g.iter().skip(start);
            let values = if let Some(i) = DEFAULT_SERIES.iter().position(|&key| key == name) {
                rows.map(|row| row.values[i]).collect()
            } else if let Some(i) = fan_index(name) {
                rows.map(|row| row.fans[i]).collect()
            } else if let Some((bsd, field)) = disk_series(name) {
                let i = usize::from(field == "write_mbs");
                rows.map(|row| row.disks.iter().find(|(n, _)| n == bsd)
                    .map_or(f64::NAN, |(_, rates)| rates[i])).collect()
            } else {
                vec![f64::NAN; rows.len()]
            };
            out.insert(name.to_string(), values);
        }
        out
    }
}

pub fn extract_series(frames: &[Snapshot], name: &str) -> Vec<f64> {
    frames
        .iter()
        .map(|f| frame_value(f, name))
        .collect()
}

fn frame_value(f: &Snapshot, name: &str) -> f64 {
    match name {
        "cpu.util" => f.cpu.util,
        "cpu.p_residency" => f.cpu.p_residency,
        "cpu.e_residency" => f.cpu.e_residency,
        "cpu.l2_residency" => f.cpu.l2_residency.unwrap_or(f64::NAN),
        "cpu.package_w" => f.cpu.package_w.unwrap_or(f64::NAN),
        "power.board_w" => f.cpu.board_w.unwrap_or(f64::NAN),
        "power.total_w" => match (f.cpu.package_w, f.gpu.power_w, f.ane.power_w) {
            (None, None, _) => f64::NAN,
            (c, g, a) => c.unwrap_or(0.0) + g.unwrap_or(0.0) + a.unwrap_or(0.0),
        },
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
        "fan.rpm" => fan_value(f, 0),
        "self.cpu_pct" => f.selfmon.cpu_pct,
        "self.rss_mb" => f.selfmon.mem_mb(),
        "cpu.load1" => f.cpu.load[0],
        "cpu.load5" => f.cpu.load[1],
        "cpu.load15" => f.cpu.load[2],
        "cpu.freq_p_mhz" => f.cpu.freq_p_mhz.unwrap_or(f64::NAN),
        "cpu.freq_e_mhz" => f.cpu.freq_e_mhz.unwrap_or(f64::NAN),
        "cpu.freq_l2_mhz" => f.cpu.freq_l2_mhz.unwrap_or(f64::NAN),
        "cpu.throttled" => f.cpu.throttled as u8 as f64,
        "cpu.proc_count" => f.cpu.proc_count as f64,
        "cpu.thread_count" => f.cpu.thread_count as f64,
        "mem.app_gb" => f.mem.app_gb,
        "mem.cache_gb" => f.mem.cache_gb,
        "mem.purgeable_gb" => f.mem.purgeable_gb,
        "mem.pagein_ps" => f.mem.pagein_ps,
        "mem.pageout_ps" => f.mem.pageout_ps,
        "thermal" => match f.thermal.as_str() {
            "fair" => 1.0,
            "serious" => 2.0,
            "critical" => 3.0,
            _ => 0.0,
        },
        "ssd.temp_c" => f.ssds.iter().filter_map(|s| s.temp_c).fold(f64::NAN, |a: f64, v| a.max(v)),
        "ssd.pct_used" => f.ssds.iter().filter_map(|s| s.pct_used).fold(f64::NAN, |a: f64, v| a.max(v)),
        "batt.health_pct" => f.battery.as_ref().and_then(|b| b.health_pct).unwrap_or(f64::NAN),
        "batt.rate_w" => f.battery.as_ref().and_then(|b| b.rate_w).unwrap_or(f64::NAN),
        "mem.wired_gb" => f.mem.wired_gb,
        "disk.d0_read_mbs" => f.disk.devices.get(0).map(|d| d.read_mbs).unwrap_or(f64::NAN),
        "disk.d0_write_mbs" => f.disk.devices.get(0).map(|d| d.write_mbs).unwrap_or(f64::NAN),
        "disk.d1_read_mbs" => f.disk.devices.get(1).map(|d| d.read_mbs).unwrap_or(f64::NAN),
        "disk.d1_write_mbs" => f.disk.devices.get(1).map(|d| d.write_mbs).unwrap_or(f64::NAN),
        _ => {
            if let Some(i) = fan_index(name) {
                return fan_value(f, i);
            }
            if let Some(idx) = name.strip_prefix("cpu.core.") {
                if let Ok(i) = idx.parse::<usize>() {
                    return f.cpu.per_core.get(i).copied().unwrap_or(f64::NAN);
                }
            }
            // Per disk: `disk.<bsd>.read_mbs` / `disk.<bsd>.write_mbs`, by disk name, not by index.
            if let Some((bsd, field)) = disk_series(name) {
                return f.disk.devices.iter().find(|d| d.name == bsd)
                    .map(|d| if field == "read_mbs" { d.read_mbs } else { d.write_mbs })
                    .unwrap_or(f64::NAN);
            }
            if let Some(tname) = name.strip_prefix("temp.") {
                return f.temps.iter().find(|t| t.name == tname).map(|t| t.temp_c).unwrap_or(f64::NAN);
            }
            f64::NAN
        }
    }
}

fn fan_value(f: &Snapshot, index: usize) -> f64 {
    f.fans.iter().find(|fan| fan.index() == Some(index))
        .map(|fan| fan.rpm as f64).unwrap_or(f64::NAN)
}

pub fn fan_index(series: &str) -> Option<usize> {
    series.strip_prefix("fan.")?.strip_suffix(".rpm")?.parse::<usize>().ok().filter(|i| *i < 8)
}

/// The series that `snapshot.history` carries (for the sparklines).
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
    "power.total_w",
    "power.board_w",
    "gpu.util",
    "gpu.temp_c",
    "ane.util",
    "cpu.load1",
    "cpu.freq_p_mhz",
    "cpu.freq_e_mhz",
    "mem.app_gb",
    "mem.cache_gb",
    "thermal",
    "ssd.temp_c",
    "batt.health_pct",
    "mem.wired_gb",
    "disk.d0_read_mbs",
    "disk.d0_write_mbs",
];
/// "disk.disk4.read_mbs" → ("disk4", "read_mbs"); the aggregate "disk.read_mbs" does not match.
pub fn disk_series(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix("disk.")?;
    let (bsd, field) = rest.rsplit_once('.')?;
    if (field == "read_mbs" || field == "write_mbs") && bsd.starts_with("disk") {
        Some((bsd, field))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{disk_series, Ring};
    use crate::types::Snapshot;

    #[test]
    fn window_is_measured_in_time_at_any_sampling_interval() {
        for interval in [1, 2, 5, 10] {
            let ring = Ring::new();
            for i in 0..400i64 {
                let mut f = Snapshot::default();
                f.ts_ms = i * interval * 1000;
                f.cpu.util = i as f64;
                ring.push(&f);
            }
            let util = &ring.series(300, &["cpu.util"])["cpu.util"];
            // The window holds the newest frame and every frame up to 300 s before it.
            assert_eq!(util.len() as i64, (300 / interval + 1).min(300), "{interval} s");
            assert_eq!(ring.len(), util.len());
            assert_eq!(util.last(), Some(&399.0));
        }
    }

    #[test]
    fn compact_history_keeps_disk_and_fan_ids_across_hotplug() {
        use crate::types::{DiskDevIo, FanMetrics};
        let ring = Ring::new();
        let mut f = Snapshot::default();
        ring.push(&f);
        f.ts_ms = 10_000;
        f.disk.devices.push(DiskDevIo { name: "disk4".into(), read_mbs: 1.5, write_mbs: 2.5, ..Default::default() });
        f.fans.push(FanMetrics { name: "Fan 1".into(), rpm: 1450 });
        ring.push(&f);
        let data = ring.series(300, &["disk.disk4.read_mbs", "disk.disk4.write_mbs", "fan.1.rpm"]);
        assert!(data["fan.1.rpm"][0].is_nan());
        assert_eq!(data["fan.1.rpm"][1], 1450.0);
        assert!(data["disk.disk4.read_mbs"][0].is_nan());
        assert_eq!(data["disk.disk4.read_mbs"][1], 1.5);
        assert_eq!(data["disk.disk4.write_mbs"][1], 2.5);
        f.ts_ms = 311_000;
        ring.push(&f);
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn per_disk_series_names() {
        assert_eq!(disk_series("disk.disk4.read_mbs"), Some(("disk4", "read_mbs")));
        assert_eq!(disk_series("disk.disk12.write_mbs"), Some(("disk12", "write_mbs")));
        assert_eq!(disk_series("disk.read_mbs"), None); // aggregate series
        assert_eq!(disk_series("disk.d0_read_mbs"), None); // legacy by-index column
        assert_eq!(disk_series("cpu.util"), None);
    }
}
