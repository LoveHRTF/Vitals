//! SQLite 分级保留存储：raw 1s×24h → 1min×90d → 5min×1y（DESIGN §3/§8 M4）。
//! 宽表 + per_core/temps JSON blob。compaction 幂等（INSERT OR REPLACE + ts 主键）。

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

use crate::types::{Annotation, Frame};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS samples_1s (
  ts INTEGER PRIMARY KEY,
  cpu_util REAL, cpu_p_res REAL, cpu_e_res REAL, cpu_temp REAL, package_w REAL,
  gpu_util REAL, gpu_power REAL, gpu_temp REAL,
  ane_util REAL, ane_power REAL,
  mem_used_gb REAL, mem_pressure INTEGER, swap_gb REAL, compressed_gb REAL,
  disk_r_mbs REAL, disk_w_mbs REAL, net_rx_mbs REAL, net_tx_mbs REAL,
  batt_pct REAL, batt_charging INTEGER, fan_rpm REAL,
  self_cpu REAL, self_rss REAL,
  cpu_load1 REAL, cpu_load5 REAL, cpu_load15 REAL,
  cpu_freq_p REAL, cpu_freq_e REAL, cpu_throttled INTEGER,
  proc_count INTEGER, thread_count INTEGER,
  mem_app_gb REAL, mem_cache_gb REAL, mem_purgeable_gb REAL,
  mem_pagein_ps REAL, mem_pageout_ps REAL,
  thermal INTEGER, ssd_temp_c REAL, ssd_pct_used REAL,
  batt_health_pct REAL, batt_rate_w REAL, board_w REAL,
  mem_wired_gb REAL, disk_d0_r_mbs REAL, disk_d0_w_mbs REAL, disk_d1_r_mbs REAL, disk_d1_w_mbs REAL,
  per_core BLOB, temps BLOB, disks BLOB
);
CREATE TABLE IF NOT EXISTS samples_1m (
  ts INTEGER PRIMARY KEY,
  cpu_util REAL, cpu_p_res REAL, cpu_e_res REAL, cpu_temp REAL, package_w REAL,
  gpu_util REAL, gpu_power REAL, gpu_temp REAL,
  ane_util REAL, ane_power REAL,
  mem_used_gb REAL, mem_pressure INTEGER, swap_gb REAL, compressed_gb REAL,
  disk_r_mbs REAL, disk_w_mbs REAL, net_rx_mbs REAL, net_tx_mbs REAL,
  batt_pct REAL, batt_charging INTEGER, fan_rpm REAL,
  self_cpu REAL, self_rss REAL,
  cpu_load1 REAL, cpu_load5 REAL, cpu_load15 REAL,
  cpu_freq_p REAL, cpu_freq_e REAL, cpu_throttled INTEGER,
  proc_count INTEGER, thread_count INTEGER,
  mem_app_gb REAL, mem_cache_gb REAL, mem_purgeable_gb REAL,
  mem_pagein_ps REAL, mem_pageout_ps REAL,
  thermal INTEGER, ssd_temp_c REAL, ssd_pct_used REAL,
  batt_health_pct REAL, batt_rate_w REAL, board_w REAL,
  mem_wired_gb REAL, disk_d0_r_mbs REAL, disk_d0_w_mbs REAL, disk_d1_r_mbs REAL, disk_d1_w_mbs REAL,
  per_core BLOB, temps BLOB, disks BLOB
);
CREATE TABLE IF NOT EXISTS samples_5m (
  ts INTEGER PRIMARY KEY,
  cpu_util REAL, cpu_p_res REAL, cpu_e_res REAL, cpu_temp REAL, package_w REAL,
  gpu_util REAL, gpu_power REAL, gpu_temp REAL,
  ane_util REAL, ane_power REAL,
  mem_used_gb REAL, mem_pressure INTEGER, swap_gb REAL, compressed_gb REAL,
  disk_r_mbs REAL, disk_w_mbs REAL, net_rx_mbs REAL, net_tx_mbs REAL,
  batt_pct REAL, batt_charging INTEGER, fan_rpm REAL,
  self_cpu REAL, self_rss REAL,
  cpu_load1 REAL, cpu_load5 REAL, cpu_load15 REAL,
  cpu_freq_p REAL, cpu_freq_e REAL, cpu_throttled INTEGER,
  proc_count INTEGER, thread_count INTEGER,
  mem_app_gb REAL, mem_cache_gb REAL, mem_purgeable_gb REAL,
  mem_pagein_ps REAL, mem_pageout_ps REAL,
  thermal INTEGER, ssd_temp_c REAL, ssd_pct_used REAL,
  batt_health_pct REAL, batt_rate_w REAL, board_w REAL,
  mem_wired_gb REAL, disk_d0_r_mbs REAL, disk_d0_w_mbs REAL, disk_d1_r_mbs REAL, disk_d1_w_mbs REAL,
  per_core BLOB, temps BLOB, disks BLOB
);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  region_from INTEGER, region_to INTEGER,
  kind TEXT NOT NULL DEFAULT 'manual'
);
CREATE INDEX IF NOT EXISTS idx_annotations_ts ON annotations(ts);
CREATE TABLE IF NOT EXISTS hub_hosts (
  host_id TEXT PRIMARY KEY,
  name TEXT, last_seen INTEGER, device TEXT
);
CREATE TABLE IF NOT EXISTS hub_samples (
  host_id TEXT, ts INTEGER, data BLOB,
  PRIMARY KEY (host_id, ts)
);
";

/// R2 新增列 → 已存在的旧库走 ALTER（CREATE TABLE IF NOT EXISTS 不会补列）。
/// "duplicate column" 错误忽略（幂等）。
const MIGRATIONS: &[&str] = &[
    "ALTER TABLE samples_1s ADD COLUMN disks BLOB",
    "ALTER TABLE samples_1m ADD COLUMN disks BLOB",
    "ALTER TABLE samples_5m ADD COLUMN disks BLOB",
    "ALTER TABLE samples_1s ADD COLUMN board_w REAL",
    "ALTER TABLE samples_1m ADD COLUMN board_w REAL",
    "ALTER TABLE samples_5m ADD COLUMN board_w REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_load1 REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_load5 REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_load15 REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_freq_p REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_freq_e REAL",
    "ALTER TABLE samples_1s ADD COLUMN cpu_throttled INTEGER",
    "ALTER TABLE samples_1s ADD COLUMN proc_count INTEGER",
    "ALTER TABLE samples_1s ADD COLUMN thread_count INTEGER",
    "ALTER TABLE samples_1s ADD COLUMN mem_app_gb REAL",
    "ALTER TABLE samples_1s ADD COLUMN mem_cache_gb REAL",
    "ALTER TABLE samples_1s ADD COLUMN mem_purgeable_gb REAL",
    "ALTER TABLE samples_1s ADD COLUMN mem_pagein_ps REAL",
    "ALTER TABLE samples_1s ADD COLUMN mem_pageout_ps REAL",
    "ALTER TABLE samples_1s ADD COLUMN thermal INTEGER",
    "ALTER TABLE samples_1s ADD COLUMN ssd_temp_c REAL",
    "ALTER TABLE samples_1s ADD COLUMN ssd_pct_used REAL",
    "ALTER TABLE samples_1s ADD COLUMN batt_health_pct REAL",
    "ALTER TABLE samples_1s ADD COLUMN batt_rate_w REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_load1 REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_load5 REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_load15 REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_freq_p REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_freq_e REAL",
    "ALTER TABLE samples_1m ADD COLUMN cpu_throttled INTEGER",
    "ALTER TABLE samples_1m ADD COLUMN proc_count INTEGER",
    "ALTER TABLE samples_1m ADD COLUMN thread_count INTEGER",
    "ALTER TABLE samples_1m ADD COLUMN mem_app_gb REAL",
    "ALTER TABLE samples_1m ADD COLUMN mem_cache_gb REAL",
    "ALTER TABLE samples_1m ADD COLUMN mem_purgeable_gb REAL",
    "ALTER TABLE samples_1m ADD COLUMN mem_pagein_ps REAL",
    "ALTER TABLE samples_1m ADD COLUMN mem_pageout_ps REAL",
    "ALTER TABLE samples_1m ADD COLUMN thermal INTEGER",
    "ALTER TABLE samples_1m ADD COLUMN ssd_temp_c REAL",
    "ALTER TABLE samples_1m ADD COLUMN ssd_pct_used REAL",
    "ALTER TABLE samples_1m ADD COLUMN batt_health_pct REAL",
    "ALTER TABLE samples_1m ADD COLUMN batt_rate_w REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_load1 REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_load5 REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_load15 REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_freq_p REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_freq_e REAL",
    "ALTER TABLE samples_5m ADD COLUMN cpu_throttled INTEGER",
    "ALTER TABLE samples_5m ADD COLUMN proc_count INTEGER",
    "ALTER TABLE samples_5m ADD COLUMN thread_count INTEGER",
    "ALTER TABLE samples_5m ADD COLUMN mem_app_gb REAL",
    "ALTER TABLE samples_5m ADD COLUMN mem_cache_gb REAL",
    "ALTER TABLE samples_5m ADD COLUMN mem_purgeable_gb REAL",
    "ALTER TABLE samples_5m ADD COLUMN mem_pagein_ps REAL",
    "ALTER TABLE samples_5m ADD COLUMN mem_pageout_ps REAL",
    "ALTER TABLE samples_5m ADD COLUMN thermal INTEGER",
    "ALTER TABLE samples_5m ADD COLUMN ssd_temp_c REAL",
    "ALTER TABLE samples_5m ADD COLUMN ssd_pct_used REAL",
    "ALTER TABLE samples_5m ADD COLUMN batt_health_pct REAL",
    "ALTER TABLE samples_5m ADD COLUMN batt_rate_w REAL",
    "ALTER TABLE samples_1s ADD COLUMN mem_wired_gb REAL",
    "ALTER TABLE samples_1s ADD COLUMN disk_d0_r_mbs REAL",
    "ALTER TABLE samples_1s ADD COLUMN disk_d0_w_mbs REAL",
    "ALTER TABLE samples_1s ADD COLUMN disk_d1_r_mbs REAL",
    "ALTER TABLE samples_1s ADD COLUMN disk_d1_w_mbs REAL",
    "ALTER TABLE samples_1m ADD COLUMN mem_wired_gb REAL",
    "ALTER TABLE samples_1m ADD COLUMN disk_d0_r_mbs REAL",
    "ALTER TABLE samples_1m ADD COLUMN disk_d0_w_mbs REAL",
    "ALTER TABLE samples_1m ADD COLUMN disk_d1_r_mbs REAL",
    "ALTER TABLE samples_1m ADD COLUMN disk_d1_w_mbs REAL",
    "ALTER TABLE samples_5m ADD COLUMN mem_wired_gb REAL",
    "ALTER TABLE samples_5m ADD COLUMN disk_d0_r_mbs REAL",
    "ALTER TABLE samples_5m ADD COLUMN disk_d0_w_mbs REAL",
    "ALTER TABLE samples_5m ADD COLUMN disk_d1_r_mbs REAL",
    "ALTER TABLE samples_5m ADD COLUMN disk_d1_w_mbs REAL",
];

const SAMPLE_COLS: &[&str] = &[
    "cpu_util", "cpu_p_res", "cpu_e_res", "cpu_temp", "package_w",
    "gpu_util", "gpu_power", "gpu_temp",
    "ane_util", "ane_power",
    "mem_used_gb", "mem_pressure", "swap_gb", "compressed_gb",
    "disk_r_mbs", "disk_w_mbs", "net_rx_mbs", "net_tx_mbs",
    "batt_pct", "batt_charging", "fan_rpm",
    "self_cpu", "self_rss",
    "cpu_load1", "cpu_load5", "cpu_load15",
    "cpu_freq_p", "cpu_freq_e", "cpu_throttled",
    "proc_count", "thread_count",
    "mem_app_gb", "mem_cache_gb", "mem_purgeable_gb",
    "mem_pagein_ps", "mem_pageout_ps",
    "thermal", "ssd_temp_c", "ssd_pct_used",
    "batt_health_pct", "batt_rate_w",
    "mem_wired_gb", "disk_d0_r_mbs", "disk_d0_w_mbs", "disk_d1_r_mbs", "disk_d1_w_mbs",
];

/// series 名 → 列名
fn col_for(series: &str) -> Option<&'static str> {
    Some(match series {
        "cpu.util" => "cpu_util",
        "cpu.p_residency" => "cpu_p_res",
        "cpu.e_residency" => "cpu_e_res",
        "cpu.temp_c" => "cpu_temp",
        "cpu.package_w" => "package_w",
        "power.board_w" => "board_w",
        "power.total_w" => "COALESCE(package_w, 0) + COALESCE(gpu_power, 0) + COALESCE(ane_power, 0)",
        "gpu.util" => "gpu_util",
        "gpu.power_w" => "gpu_power",
        "gpu.temp_c" => "gpu_temp",
        "ane.util" => "ane_util",
        "ane.power_w" => "ane_power",
        "mem.used_gb" => "mem_used_gb",
        "mem.pressure" => "mem_pressure",
        "mem.swap_gb" => "swap_gb",
        "mem.compressed_gb" => "compressed_gb",
        "disk.read_mbs" => "disk_r_mbs",
        "disk.write_mbs" => "disk_w_mbs",
        "net.rx_mbs" => "net_rx_mbs",
        "net.tx_mbs" => "net_tx_mbs",
        "batt.pct" => "batt_pct",
        "batt.charging" => "batt_charging",
        "fan.rpm" => "fan_rpm",
        "self.cpu_pct" => "self_cpu",
        "self.rss_mb" => "self_rss",
        "cpu.load1" => "cpu_load1",
        "cpu.load5" => "cpu_load5",
        "cpu.load15" => "cpu_load15",
        "cpu.freq_p_mhz" => "cpu_freq_p",
        "cpu.freq_e_mhz" => "cpu_freq_e",
        "cpu.throttled" => "cpu_throttled",
        "cpu.proc_count" => "proc_count",
        "cpu.thread_count" => "thread_count",
        "mem.app_gb" => "mem_app_gb",
        "mem.cache_gb" => "mem_cache_gb",
        "mem.purgeable_gb" => "mem_purgeable_gb",
        "mem.pagein_ps" => "mem_pagein_ps",
        "mem.pageout_ps" => "mem_pageout_ps",
        "thermal" => "thermal",
        "ssd.temp_c" => "ssd_temp_c",
        "ssd.pct_used" => "ssd_pct_used",
        "batt.health_pct" => "batt_health_pct",
        "batt.rate_w" => "batt_rate_w",
        "mem.wired_gb" => "mem_wired_gb",
        "disk.d0_read_mbs" => "disk_d0_r_mbs",
        "disk.d0_write_mbs" => "disk_d0_w_mbs",
        "disk.d1_read_mbs" => "disk_d1_r_mbs",
        "disk.d1_write_mbs" => "disk_d1_w_mbs",
        _ => return None,
    })
}

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        conn.execute_batch(SCHEMA)?;
        // 旧库补列（新库列已存在 → duplicate column 错误忽略）
        for m in MIGRATIONS {
            let _ = conn.execute(m, []);
        }
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn insert_sample(&self, ts_s: i64, f: &Frame) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let per_core = serde_json::to_string(&f.cpu.per_core)?;
        let temps = serde_json::to_string(&f.temps)?;
        // 逐盘 IO：{"disk0":[读,写],…}，按盘名存（盘数不限、插拔不串盘）
        let disks = serde_json::to_string(
            &f.disk.devices.iter().map(|d| (d.name.clone(), [d.read_mbs, d.write_mbs])).collect::<BTreeMap<_, _>>(),
        )?;
        let pressure = match f.mem.pressure.as_str() {
            "critical" => 2,
            "warn" => 1,
            _ => 0,
        };
        let charging = f.battery.as_ref().map(|b| b.charging as i32).unwrap_or(-1);
        let fan_rpm = f.fans.first().map(|x| x.rpm as f64);
        let thermal = match f.thermal.as_str() {
            "fair" => 1,
            "serious" => 2,
            "critical" => 3,
            _ => 0,
        };
        let ssd_temp = f.ssds.iter().filter_map(|s| s.temp_c).fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a: f64| a.max(v))));
        let ssd_used = f.ssds.iter().filter_map(|s| s.pct_used).fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a: f64| a.max(v))));
        let nan = f64::NAN;
        conn.execute(
            "INSERT OR REPLACE INTO samples_1s (ts, cpu_util, cpu_p_res, cpu_e_res, cpu_temp, package_w,
             gpu_util, gpu_power, gpu_temp, ane_util, ane_power,
             mem_used_gb, mem_pressure, swap_gb, compressed_gb,
             disk_r_mbs, disk_w_mbs, net_rx_mbs, net_tx_mbs,
             batt_pct, batt_charging, fan_rpm, self_cpu, self_rss,
             cpu_load1, cpu_load5, cpu_load15, cpu_freq_p, cpu_freq_e, cpu_throttled,
             proc_count, thread_count, mem_app_gb, mem_cache_gb, mem_purgeable_gb,
             mem_pagein_ps, mem_pageout_ps, thermal, ssd_temp_c, ssd_pct_used,
             batt_health_pct, batt_rate_w, mem_wired_gb,
             disk_d0_r_mbs, disk_d0_w_mbs, disk_d1_r_mbs, disk_d1_w_mbs, board_w, per_core, temps, disks)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24,
                     ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43, ?44, ?45,
                     ?46, ?47, ?48, ?49, ?50, ?51)",
            params![
                ts_s,
                f.cpu.util, f.cpu.p_residency, f.cpu.e_residency,
                f.cpu.temp_c.unwrap_or(nan), f.cpu.package_w.unwrap_or(nan),
                f.gpu.util.unwrap_or(nan), f.gpu.power_w.unwrap_or(nan), f.gpu.temp_c.unwrap_or(nan),
                f.ane.util.unwrap_or(nan), f.ane.power_w.unwrap_or(nan),
                f.mem.used_gb, pressure, f.mem.swap_gb, f.mem.compressed_gb,
                f.disk.read_mbs, f.disk.write_mbs,
                f.net.values().map(|i| i.rx_mbs).sum::<f64>(),
                f.net.values().map(|i| i.tx_mbs).sum::<f64>(),
                f.battery.as_ref().and_then(|b| b.pct).unwrap_or(nan),
                charging,
                fan_rpm.unwrap_or(nan),
                f.selfmon.cpu_pct, f.selfmon.rss_mb,
                f.cpu.load[0], f.cpu.load[1], f.cpu.load[2],
                f.cpu.freq_p_mhz.unwrap_or(nan), f.cpu.freq_e_mhz.unwrap_or(nan), f.cpu.throttled as i32,
                f.cpu.proc_count as i64, f.cpu.thread_count as i64,
                f.mem.app_gb, f.mem.cache_gb, f.mem.purgeable_gb,
                f.mem.pagein_ps, f.mem.pageout_ps,
                thermal, ssd_temp.unwrap_or(nan), ssd_used.unwrap_or(nan),
                f.battery.as_ref().and_then(|b| b.health_pct).unwrap_or(nan),
                f.battery.as_ref().and_then(|b| b.rate_w).unwrap_or(nan),
                f.mem.wired_gb,
                f.disk.devices.get(0).map(|d| d.read_mbs).unwrap_or(nan),
                f.disk.devices.get(0).map(|d| d.write_mbs).unwrap_or(nan),
                f.disk.devices.get(1).map(|d| d.read_mbs).unwrap_or(nan),
                f.disk.devices.get(1).map(|d| d.write_mbs).unwrap_or(nan),
                f.cpu.board_w.unwrap_or(nan),
                per_core, temps, disks,
            ],
        )?;
        Ok(())
    }

    /// 范围查询。step=auto → 目标 ~600 点/序列，按范围选档（1s/1min/5min）。
    /// 返回 series → [(ts, value)]。
    pub fn query_history(&self, series: &[String], from: i64, to: i64, step_req: Option<u32>) -> anyhow::Result<(u32, BTreeMap<String, Vec<(i64, f64)>>)> {
        let range = (to - from).max(1);
        // 档位选择：既看范围长度也看窗口新旧——
        // 旧 bug：只按 range 选档，查"一天前的 6h 窗"会打只有最近 24h 的 1s 档 → 空。
        let now = chrono::Utc::now().timestamp();
        let (tier, tier_step): (&str, i64) = if range <= 86400 && to > now - 86400 {
            ("samples_1s", 1)
        } else if to > now - 90 * 86400 {
            ("samples_1m", 60)
        } else {
            ("samples_5m", 300)
        };
        let step = step_req.unwrap_or_else(|| {
            let auto = (range / 600).max(1) as u32;
            // 对齐到档位粒度
            auto.max(tier_step as u32)
        });
        let step = step.max(tier_step as u32) as i64;

        let conn = self.conn.lock().unwrap();
        let mut out: BTreeMap<String, Vec<(i64, f64)>> = BTreeMap::new();
        let blob_series: Vec<&String> = series
            .iter()
            .filter(|s| s.starts_with("cpu.core.") || s.starts_with("temp.") || crate::store::ring::disk_series(s).is_some())
            .collect();
        let col_series: Vec<&String> = series.iter().filter(|s| col_for(s).is_some()).collect();

        if !col_series.is_empty() {
            let mut sql = format!(
                "SELECT ts/{}*{} AS bts, {} FROM {} WHERE ts >= ?1 AND ts <= ?2 GROUP BY bts ORDER BY bts",
                step,
                step,
                col_series
                    .iter()
                    .map(|s| format!("AVG({})", col_for(s).unwrap()))
                    .collect::<Vec<_>>()
                    .join(", "),
                tier
            );
            let _ = &mut sql;
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(params![from, to])?;
            let mut buckets: Vec<(i64, Vec<f64>)> = Vec::new();
            while let Some(row) = rows.next()? {
                let bts: i64 = row.get(0)?;
                let mut vals = Vec::with_capacity(col_series.len());
                for i in 0..col_series.len() {
                    let v: Option<f64> = row.get(i + 1)?;
                    vals.push(v.unwrap_or(f64::NAN));
                }
                buckets.push((bts, vals));
            }
            for (i, s) in col_series.iter().enumerate() {
                out.insert(
                    s.to_string(),
                    buckets.iter().map(|(ts, vals)| (*ts, vals[i])).collect(),
                );
            }
        }

        if !blob_series.is_empty() {
            // per-core / temp blob：拉原始行在 Rust 侧提取
            let mut stmt = conn.prepare(&format!(
                "SELECT ts, per_core, temps, disks FROM {} WHERE ts >= ?1 AND ts <= ?2 ORDER BY ts",
                tier
            ))?;
            let mut rows = stmt.query(params![from, to])?;
            // blob 列可能是 NULL（加列前的旧行）——必须按 Option 读，否则一行 NULL 就让整个查询报错
            let mut all: Vec<(i64, String, String, String)> = Vec::new();
            while let Some(row) = rows.next()? {
                let ts: i64 = row.get(0)?;
                let pc: Option<String> = row.get(1)?;
                let tp: Option<String> = row.get(2)?;
                let dk: Option<String> = row.get(3)?;
                all.push((ts, pc.unwrap_or_default(), tp.unwrap_or_default(), dk.unwrap_or_default()));
            }
            // 降采样到 step
            let mut sampled: Vec<&(i64, String, String, String)> = Vec::new();
            let mut last = i64::MIN;
            for row in &all {
                if row.0 - last >= step || sampled.is_empty() {
                    sampled.push(row);
                    last = row.0;
                }
            }
            for s in &blob_series {
                let mut vals = Vec::new();
                if let Some(idx) = s.strip_prefix("cpu.core.") {
                    if let Ok(i) = idx.parse::<usize>() {
                        for (ts, pc, _, _) in sampled.iter().copied() {
                            let arr: Vec<f64> = serde_json::from_str(pc).unwrap_or_default();
                            vals.push((*ts, arr.get(i).copied().unwrap_or(f64::NAN)));
                        }
                    }
                } else if let Some((bsd, field)) = crate::store::ring::disk_series(s) {
                    let idx = if field == "read_mbs" { 0 } else { 1 };
                    for (ts, _, _, dk) in sampled.iter().copied() {
                        let map: BTreeMap<String, [f64; 2]> = serde_json::from_str(dk).unwrap_or_default();
                        vals.push((*ts, map.get(bsd).map(|v| v[idx]).unwrap_or(f64::NAN)));
                    }
                } else if let Some(tname) = s.strip_prefix("temp.") {
                    for (ts, _, tp, _) in sampled.iter().copied() {
                        let arr: Vec<serde_json::Value> = serde_json::from_str(tp).unwrap_or_default();
                        let v = arr.iter().find(|v| v["name"].as_str() == Some(tname)).and_then(|v| v["temp_c"].as_f64()).unwrap_or(f64::NAN);
                        vals.push((*ts, v));
                    }
                }
                out.insert(s.to_string(), vals);
            }
        }

        Ok((step as u32, out))
    }

    /// compaction：1s→1m（>24h）降采样；然后按配置保留天数（补15，默认 7d）删掉
    /// 三张采样表的过期数据。幂等。
    pub fn compact(&self, retention_days: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().timestamp();
        let cut_1s = now - 86400;
        let cut_all = now - retention_days.max(1) * 86400;

        // 1s → 1m
        conn.execute(&format!(
            "INSERT OR REPLACE INTO samples_1m (ts, {}, per_core, temps, disks) SELECT ts/60*60, {}, per_core, temps, disks FROM samples_1s WHERE ts < ?1 GROUP BY ts/60*60",
            SAMPLE_COLS.join(", "),
            SAMPLE_COLS.iter().map(|c| format!("AVG({})", c)).collect::<Vec<_>>().join(", ")
        ), params![cut_1s])?;
        conn.execute("DELETE FROM samples_1s WHERE ts < ?1", params![cut_1s])?;

        // 1m → 5m（保留期内也降采样，省空间）
        conn.execute(&format!(
            "INSERT OR REPLACE INTO samples_5m (ts, {}, per_core, temps, disks) SELECT ts/300*300, {}, per_core, temps, disks FROM samples_1m WHERE ts < ?1 GROUP BY ts/300*300",
            SAMPLE_COLS.join(", "),
            SAMPLE_COLS.iter().map(|c| format!("AVG({})", c)).collect::<Vec<_>>().join(", ")
        ), params![cut_all])?;
        conn.execute("DELETE FROM samples_1m WHERE ts < ?1", params![cut_all])?;

        // 超过保留天数全删（用户反馈 2026-12-29：设置里可配，默认 7 天）
        conn.execute("DELETE FROM samples_1s WHERE ts < ?1", params![cut_all])?;
        conn.execute("DELETE FROM samples_5m WHERE ts < ?1", params![cut_all])?;
        Ok(())
    }

    // ---- annotations ----

    pub fn add_annotation(&self, ts: i64, text: &str, tags: &[String], region_from: Option<i64>, region_to: Option<i64>, kind: &str) -> anyhow::Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO annotations (ts, text, tags, region_from, region_to, kind) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![ts, text, tags.join(","), region_from, region_to, kind],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_annotations(&self, from: i64, to: i64) -> anyhow::Result<Vec<Annotation>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, ts, text, tags, region_from, region_to, kind FROM annotations WHERE ts >= ?1 AND ts <= ?2 AND kind != 'alert' ORDER BY ts")?; // 告警功能已删：旧库里遗留的告警注释不再返回（不删数据）
        let rows = stmt.query_map(params![from, to], |row| {
            Ok(Annotation {
                id: row.get(0)?,
                ts: row.get(1)?,
                text: row.get(2)?,
                tags: row.get::<_, String>(3)?.split(',').filter(|s| !s.is_empty()).map(|s| s.to_string()).collect(),
                region_from: row.get(4)?,
                region_to: row.get(5)?,
                kind: row.get(6)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    // ---- hub (M6) ----

    pub fn hub_upsert_host(&self, host_id: &str, name: &str, device_json: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().timestamp();
        conn.execute(
            "INSERT INTO hub_hosts (host_id, name, last_seen, device) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(host_id) DO UPDATE SET name=?2, last_seen=?3, device=?4",
            params![host_id, name, now, device_json],
        )?;
        Ok(())
    }

    pub fn hub_insert_sample(&self, host_id: &str, ts: i64, data: &[u8]) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT OR REPLACE INTO hub_samples (host_id, ts, data) VALUES (?1, ?2, ?3)", params![host_id, ts, data.to_vec()])?;
        Ok(())
    }

    pub fn hub_list_hosts(&self) -> anyhow::Result<Vec<(String, String, i64, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT host_id, name, last_seen, device FROM hub_hosts ORDER BY name")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn hub_latest(&self, host_id: &str) -> anyhow::Result<Option<(i64, String)>> {
        let conn = self.conn.lock().unwrap();
        let r: Option<(i64, Vec<u8>)> = conn
            .query_row("SELECT ts, data FROM hub_samples WHERE host_id = ?1 ORDER BY ts DESC LIMIT 1", params![host_id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?)))
            .ok();
        Ok(r.map(|(ts, data)| (ts, String::from_utf8_lossy(&data).into_owned())))
    }

    pub fn hub_range(&self, host_id: &str, from: i64, to: i64, step: i64) -> anyhow::Result<Vec<(i64, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT ts/(?4)*?4 AS b, data FROM hub_samples WHERE host_id=?1 AND ts>=?2 AND ts<=?3 GROUP BY b ORDER BY b")?;
        let rows = stmt.query_map(params![host_id, from, to, step], |row| Ok((row.get::<_, i64>(0)?, String::from_utf8_lossy(&row.get::<_, Vec<u8>>(1)?).into_owned())))?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }
}