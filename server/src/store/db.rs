//! SQLite store with tiered retention: 1 s rows for 24 h, then 1 min and 5 min averages.
//! Wide tables plus JSON blobs for the per-core, temperature and per-disk values. Compaction is idempotent
//! (`INSERT OR REPLACE` on the `ts` primary key).

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection};

use crate::types::{Annotation, Snapshot};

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
";

/// Columns added after the first schema. `CREATE TABLE IF NOT EXISTS` does not add columns to an existing
/// table, so old databases get them through ALTER; the "duplicate column" error is ignored.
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

// Fan 0 reuses the original column, so old data stays queryable. The other fans have data only from
// when they were first recorded.
const FAN_COLS: [&str; 8] = ["fan_rpm", "fan1_rpm", "fan2_rpm", "fan3_rpm", "fan4_rpm", "fan5_rpm", "fan6_rpm", "fan7_rpm"];

// Third core tier (perflevel2; Efficiency on M6). Always NULL on two-tier machines.
const LEVEL2_COLS: [&str; 2] = ["cpu_l2_res", "cpu_freq_l2"];

const SAMPLE_COLS: &[&str] = &[
    "cpu_util", "cpu_p_res", "cpu_e_res", "cpu_temp", "package_w",
    "gpu_util", "gpu_power", "gpu_temp",
    "ane_util", "ane_power",
    "mem_used_gb", "mem_pressure", "swap_gb", "compressed_gb",
    "disk_r_mbs", "disk_w_mbs", "net_rx_mbs", "net_tx_mbs",
    "batt_pct", "batt_charging",
    "self_cpu", "self_rss",
    "cpu_load1", "cpu_load5", "cpu_load15",
    "cpu_freq_p", "cpu_freq_e", "cpu_throttled",
    "proc_count", "thread_count",
    "mem_app_gb", "mem_cache_gb", "mem_purgeable_gb",
    "mem_pagein_ps", "mem_pageout_ps",
    "thermal", "ssd_temp_c", "ssd_pct_used",
    "batt_health_pct", "batt_rate_w",
    "board_w", "mem_wired_gb", "disk_d0_r_mbs", "disk_d0_w_mbs", "disk_d1_r_mbs", "disk_d1_w_mbs",
];

fn col_for(series: &str) -> Option<&'static str> {
    Some(match series {
        "cpu.util" => "cpu_util",
        "cpu.p_residency" => "cpu_p_res",
        "cpu.e_residency" => "cpu_e_res",
        "cpu.temp_c" => "cpu_temp",
        "cpu.package_w" => "package_w",
        "power.board_w" => "board_w",
        "power.total_w" => "CASE WHEN package_w IS NOT NULL OR gpu_power IS NOT NULL
                            THEN COALESCE(package_w, 0) + COALESCE(gpu_power, 0) + COALESCE(ane_power, 0) END",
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
        "cpu.l2_residency" => "cpu_l2_res",
        "cpu.freq_l2_mhz" => "cpu_freq_l2",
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
        _ => FAN_COLS[crate::store::ring::fan_index(series)?],
    })
}

pub struct Db {
    conn: Mutex<Connection>,
}

// Compaction runs hourly, so the actual tier boundaries can lag behind the clock.
// Prefer finer readings when a rollup covers the same interval (e.g. seeded data).
const HISTORY_TIERS: [(u32, &str); 3] = [
    (1, "FROM samples_1s WHERE ts BETWEEN ?1 AND ?2"),
    (60, "FROM samples_1m m WHERE ts BETWEEN ?1 AND ?2
          AND NOT EXISTS (SELECT 1 FROM samples_1s WHERE ts >= m.ts AND ts < m.ts + 60)"),
    (300, "FROM samples_5m f WHERE ts BETWEEN ?1 AND ?2
           AND NOT EXISTS (SELECT 1 FROM samples_1s WHERE ts >= f.ts AND ts < f.ts + 300)
           AND NOT EXISTS (SELECT 1 FROM samples_1m WHERE ts >= f.ts AND ts < f.ts + 300)"),
];

fn read_json<T: serde::de::DeserializeOwned + Default>(row: &rusqlite::Row<'_>, col: usize) -> rusqlite::Result<T> {
    use rusqlite::types::ValueRef;
    Ok(match row.get_ref(col)? {
        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => serde_json::from_slice(bytes).unwrap_or_default(),
        _ => T::default(),
    })
}

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        conn.execute_batch(SCHEMA)?;
        // A current database already has these columns and answers "duplicate column".
        for m in MIGRATIONS {
            let _ = conn.execute(m, []);
        }
        for table in ["samples_1s", "samples_1m", "samples_5m"] {
            let columns = conn.prepare(&format!("SELECT * FROM {table} LIMIT 0"))?;
            for col in FAN_COLS[1..].iter().chain(&LEVEL2_COLS) {
                if columns.column_index(col).is_err() {
                    conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} REAL"), [])?;
                }
            }
        }
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn insert_sample(&self, ts_s: i64, f: &Snapshot) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let per_core = serde_json::to_string(&f.cpu.per_core)?;
        let temps = serde_json::to_string(&f.temps)?;
        // Per-disk I/O as {"disk0":[read,write],…}, keyed by disk name: any number of disks, and
        // hot-plugging does not shift them.
        let disks = serde_json::to_string(
            &f.disk.devices.iter().map(|d| (d.name.clone(), [d.read_mbs, d.write_mbs])).collect::<BTreeMap<_, _>>(),
        )?;
        let pressure = match f.mem.pressure.as_str() {
            "critical" => 2,
            "warn" => 1,
            _ => 0,
        };
        let charging = f.battery.as_ref().map(|b| b.charging as i32).unwrap_or(-1);
        let mut rpm = [None; FAN_COLS.len()];
        for fan in &f.fans {
            if let Some(i) = fan.index() {
                rpm[i] = Some(fan.rpm);
            }
        }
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
             disk_d0_r_mbs, disk_d0_w_mbs, disk_d1_r_mbs, disk_d1_w_mbs, board_w, per_core, temps, disks,
             fan1_rpm, fan2_rpm, fan3_rpm, fan4_rpm, fan5_rpm, fan6_rpm, fan7_rpm, cpu_l2_res, cpu_freq_l2)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24,
                     ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43, ?44, ?45,
                     ?46, ?47, ?48, ?49, ?50, ?51, ?52, ?53, ?54, ?55, ?56, ?57, ?58, ?59, ?60)",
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
                rpm[0],
                f.selfmon.cpu_pct, f.selfmon.mem_mb(),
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
                rpm[1], rpm[2], rpm[3], rpm[4], rpm[5], rpm[6], rpm[7],
                f.cpu.l2_residency, f.cpu.freq_l2_mhz,
            ],
        )?;
        Ok(())
    }

    /// With no requested step, aim for about 600 points per series across all stored resolutions.
    pub fn query_history(&self, series: &[String], from: i64, to: i64, step_req: Option<u32>) -> anyhow::Result<(u32, BTreeMap<String, Vec<(i64, f64)>>)> {
        let conn = self.conn.lock().unwrap();
        let mut tiers = Vec::new();
        for (seconds, source) in HISTORY_TIERS {
            let mut check = conn.prepare_cached(&format!("SELECT 1 {source} LIMIT 1"))?;
            if check.exists(params![from, to])? {
                tiers.push((seconds, source));
            }
        }
        if tiers.is_empty() {
            tiers.push(HISTORY_TIERS[0]);
        }
        let auto = (to.saturating_sub(from) / 600).clamp(1, u32::MAX as i64) as u32;
        let step = step_req.unwrap_or(auto).max(tiers[0].0) as i64;
        let samples = |fields: &str| {
            tiers.iter().map(|(seconds, source)| {
                format!("SELECT ts, {seconds} AS seconds, {fields} {source}")
            }).collect::<Vec<_>>().join(" UNION ALL ")
        };
        let mut out: BTreeMap<String, Vec<(i64, f64)>> = BTreeMap::new();
        let blob_series: Vec<&String> = series
            .iter()
            .filter(|s| s.starts_with("cpu.core.") || s.starts_with("temp.") || crate::store::ring::disk_series(s).is_some())
            .collect();
        let col_series: Vec<&String> = series.iter().filter(|s| col_for(s).is_some()).collect();

        if !col_series.is_empty() {
            let fields = col_series.iter().enumerate()
                .map(|(i, s)| format!("{} AS v{i}", col_for(s).unwrap()))
                .collect::<Vec<_>>().join(", ");
            // A minute average and a one-second reading can share an output bucket.
            // Weight by duration, excluding missing readings from both sums.
            let averages = (0..col_series.len()).map(|i| {
                if tiers.len() == 1 {
                    format!("AVG(v{i})")
                } else {
                    format!("SUM(v{i} * seconds) * 1.0 / SUM(seconds) FILTER (WHERE v{i} IS NOT NULL)")
                }
            }).collect::<Vec<_>>().join(", ");
            let sql = format!(
                "SELECT ts/{step}*{step} AS bts, {averages} FROM ({}) GROUP BY bts ORDER BY bts",
                samples(&fields)
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(params![from, to])?;
            // Stream each result directly into its final series, including duplicate
            // requested keys only once in the output map.
            let mut columns = vec![Vec::new(); col_series.len()];
            while let Some(row) = rows.next()? {
                let ts = row.get(0)?;
                for (i, column) in columns.iter_mut().enumerate() {
                    let value: Option<f64> = row.get(i + 1)?;
                    column.push((ts, value.unwrap_or(f64::NAN)));
                }
            }
            out.extend(col_series.into_iter().cloned().zip(columns));
        }

        if !blob_series.is_empty() {
            // Select only required JSON columns. Decode a retained row once for all its
            // cores, sensors and disks, then drop it before advancing the cursor.
            enum Field<'a> { Core(usize), Temp(&'a str), Disk(&'a str, usize) }
            #[derive(serde::Deserialize)]
            struct Reading { name: String, temp_c: Option<f64> }
            let mut fields = Vec::new();
            let mut columns = ["NULL"; 3];
            for name in blob_series {
                let field = if let Some(core) = name.strip_prefix("cpu.core.") {
                    let Ok(i) = core.parse() else { continue };
                    columns[0] = "per_core";
                    Field::Core(i)
                } else if let Some(sensor) = name.strip_prefix("temp.") {
                    columns[1] = "temps";
                    Field::Temp(sensor)
                } else if let Some((bsd, dir)) = crate::store::ring::disk_series(name) {
                    columns[2] = "disks";
                    Field::Disk(bsd, usize::from(dir == "write_mbs"))
                } else {
                    continue;
                };
                fields.push((name, field, Vec::new()));
            }
            let mut stmt = conn.prepare(&format!("{} ORDER BY ts", samples(&columns.join(", "))))?;
            let mut rows = stmt.query(params![from, to])?;
            let mut last = None;
            while let Some(row) = rows.next()? {
                let ts: i64 = row.get(0)?;
                if last.is_some_and(|prev| ts.saturating_sub(prev) < step) {
                    continue;
                }
                last = Some(ts);
                // A NULL is expected for columns missing from older samples.
                let cores: Vec<f64> = read_json(row, 2)?;
                let temps: Vec<Reading> = read_json(row, 3)?;
                let disks: BTreeMap<String, [f64; 2]> = read_json(row, 4)?;
                for (_, field, values) in &mut fields {
                    let value = match *field {
                        Field::Core(i) => cores.get(i).copied(),
                        Field::Temp(name) => temps.iter().find(|t| t.name == name).and_then(|t| t.temp_c),
                        Field::Disk(bsd, i) => disks.get(bsd).map(|rates| rates[i]),
                    };
                    values.push((ts, value.unwrap_or(f64::NAN)));
                }
            }
            for (name, _, values) in fields {
                out.insert(name.clone(), values);
            }
        }

        Ok((step as u32, out))
    }

    /// Downsamples 1 s rows older than 24 h into 1 min rows, then removes everything older than the retention
    /// period from the three sample tables. Idempotent.
    pub fn compact(&self, retention_days: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().timestamp();
        // Only move complete minutes. Otherwise the next pass replaces a partial minute.
        let cut_1s = (now - 86400) / 60 * 60;
        let cut_all = now - retention_days.max(1) * 86400;

        let cols = [SAMPLE_COLS, &FAN_COLS, &LEVEL2_COLS].concat();
        let names = cols.join(", ");
        let averages = cols.iter().map(|c| format!("AVG({c})")).collect::<Vec<_>>().join(", ");
        conn.execute(&format!(
            "INSERT OR REPLACE INTO samples_1m (ts, {}, per_core, temps, disks) SELECT ts/60*60, {}, per_core, temps, disks FROM samples_1s WHERE ts < ?1 GROUP BY ts/60*60",
            names, averages
        ), params![cut_1s])?;
        conn.execute("DELETE FROM samples_1s WHERE ts < ?1", params![cut_1s])?;

        conn.execute(&format!(
            "INSERT OR REPLACE INTO samples_5m (ts, {}, per_core, temps, disks) SELECT ts/300*300, {}, per_core, temps, disks FROM samples_1m WHERE ts < ?1 GROUP BY ts/300*300",
            names, averages
        ), params![cut_all])?;
        conn.execute("DELETE FROM samples_1m WHERE ts < ?1", params![cut_all])?;

        conn.execute("DELETE FROM samples_1s WHERE ts < ?1", params![cut_all])?;
        conn.execute("DELETE FROM samples_5m WHERE ts < ?1", params![cut_all])?;
        Ok(())
    }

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
        // Alerts no longer exist. Old databases may still hold alert annotations: hide them, keep the rows.
        let mut stmt = conn.prepare("SELECT id, ts, text, tags, region_from, region_to, kind FROM annotations WHERE ts >= ?1 AND ts <= ?2 AND kind != 'alert' ORDER BY ts")?;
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

}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_includes_recent_samples_after_compaction() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let now = chrono::Utc::now().timestamp() / 300 * 300;
        let names = ["cpu.util".into(), "cpu.core.0".into()];
        for (ts, util) in [(now - 2 * 86400, 0.25), (now - 3600, 0.75)] {
            let mut f = Snapshot::default();
            f.cpu.util = util;
            f.cpu.per_core = vec![util];
            db.insert_sample(ts, &f).unwrap();
        }
        db.compact(7).unwrap();
        for days in [7, 30] {
            let (_, data) = db.query_history(&names, now - days * 86400, now, None).unwrap();
            for name in &names {
                assert_eq!(data[name].iter().map(|p| p.1).collect::<Vec<_>>(), [0.25, 0.75]);
            }
        }
    }

    #[test]
    fn history_uses_available_tiers_and_prefers_finer_samples_on_overlap() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let t = chrono::Utc::now().timestamp() / 300 * 300 - 86400;
        let names = ["cpu.util".into(), "cpu.core.0".into()];
        for (table, offset, value) in [
            ("samples_5m", -600, 0.125), ("samples_5m", -300, 1.0),
            ("samples_1m", -300, 0.25), ("samples_1m", 0, 1.0),
            ("samples_1s", 0, 0.5), ("samples_1s", 1, 1.0),
        ] {
            db.conn.lock().unwrap().execute(
                &format!("INSERT INTO {table}(ts, cpu_util, per_core) VALUES (?1, ?2, ?3)"),
                params![t + offset, value, format!("[{value}]")],
            ).unwrap();
        }
        let (_, data) = db.query_history(&names, t - 600, t + 300, Some(300)).unwrap();
        assert_eq!(data["cpu.util"], [(t - 600, 0.125), (t - 300, 0.25), (t, 0.75)]);
        assert_eq!(data["cpu.core.0"], [(t - 600, 0.125), (t - 300, 0.25), (t, 0.5)]);
    }

    #[test]
    fn mixed_bucket_weights_each_resolution_and_skips_missing_power() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let t = 1_800_000_000;
        db.conn.lock().unwrap().execute(
            "INSERT INTO samples_1m(ts, cpu_util) VALUES (?1, 0.25)", [t],
        ).unwrap();
        let mut f = Snapshot::default();
        f.cpu.util = 0.75;
        f.cpu.package_w = Some(2.5);
        db.insert_sample(t + 60, &f).unwrap();
        db.insert_sample(t + 61, &f).unwrap();
        let names = ["cpu.util".into(), "power.total_w".into(), "power.board_w".into()];
        let (_, data) = db.query_history(&names, t, t + 119, Some(120)).unwrap();
        assert_eq!(data["cpu.util"], [(t, (60.0 * 0.25 + 2.0 * 0.75) / 62.0)]);
        assert_eq!(data["power.total_w"], [(t, 2.5)]);
        assert!(data["power.board_w"][0].1.is_nan());
    }

    #[test]
    fn chip_power_matches_live_missing_zero_and_partial_readings() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let t = chrono::Utc::now().timestamp() / 60 * 60 - 60;
        let mut frames = vec![Snapshot::default(); 5];
        frames[1].ane.power_w = Some(1.0);
        frames[2].cpu.package_w = Some(0.0);
        frames[3].gpu.power_w = Some(2.0);
        frames[4].cpu.package_w = Some(3.0);
        frames[4].gpu.power_w = Some(1.0);
        frames[4].ane.power_w = Some(0.5);
        for (i, f) in frames.iter().enumerate() {
            db.insert_sample(t + i as i64, f).unwrap();
        }
        let key = "power.total_w";
        let (_, data) = db.query_history(&[key.into()], t, t + 4, Some(1)).unwrap();
        let live = crate::store::ring::extract_series(&frames, key);
        let values: Vec<_> = data[key].iter().map(|p| p.1).collect();
        let json = serde_json::to_value(values).unwrap();
        assert_eq!(json, serde_json::json!([null, null, 0.0, 2.0, 4.5]));
        assert_eq!(json, serde_json::to_value(live).unwrap());
        let (_, avg) = db.query_history(&[key.into()], t, t + 4, Some(60)).unwrap();
        assert_eq!(avg[key], [(t, 6.5 / 3.0)]);
    }

    #[test]
    fn fan_history_keeps_channels_separate_and_preserves_legacy_data() {
        use crate::types::FanMetrics;
        let db = Db::open(Path::new(":memory:")).unwrap();
        let t = chrono::Utc::now().timestamp() / 60 * 60 - 120;
        let names = ["fan.rpm".into(), "fan.0.rpm".into(), "fan.1.rpm".into()];
        db.conn.lock().unwrap().execute("INSERT INTO samples_1s(ts,fan_rpm) VALUES (?1,990)", [t]).unwrap();
        let mut f = Snapshot::default();
        f.fans.push(FanMetrics { name: "Fan 1".into(), rpm: 0 });
        db.insert_sample(t + 1, &f).unwrap();
        f.fans[0].rpm = 1240;
        f.fans.push(FanMetrics { name: "Fan 0".into(), rpm: 1120 });
        db.insert_sample(t + 2, &f).unwrap();
        let (_, data) = db.query_history(&names, t, t + 2, Some(1)).unwrap();
        for key in ["fan.rpm", "fan.0.rpm"] {
            assert_eq!(data[key][0].1, 990.0);
            assert!(data[key][1].1.is_nan());
            assert_eq!(data[key][2].1, 1120.0);
        }
        assert!(data["fan.1.rpm"][0].1.is_nan());
        assert_eq!(data["fan.1.rpm"][1].1, 0.0);
        assert_eq!(data["fan.1.rpm"][2].1, 1240.0);
        let old = t - 2 * 86400;
        db.insert_sample(old, &f).unwrap();
        f.fans[0].rpm = 1400;
        db.insert_sample(old + 1, &f).unwrap();
        db.compact(7).unwrap();
        let (_, history) = db.query_history(&names, old, old + 60, None).unwrap();
        assert_eq!(history["fan.1.rpm"], [(old, 1320.0)]);
        assert_eq!(history["fan.0.rpm"], [(old, 1120.0)]);
        assert_eq!(crate::store::ring::extract_series(&[f], "fan.1.rpm"), [1400.0]);
    }

    #[test]
    fn history_handles_mixed_columns_and_legacy_sensor_rows() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let ts = chrono::Utc::now().timestamp();
        db.conn.lock().unwrap().execute(
            "INSERT INTO samples_1s(ts,per_core,temps,disks) VALUES (?1,?2,?3,?4)",
            params![ts, "[0.25,0.75]", r#"[{"name":"die","temp_c":51},{"name":"fan","temp_c":null}]"#,
                r#"{"disk0":[14.0,3.5]}"#],
        ).unwrap();
        let groups = [
            (vec!["cpu.core.0", "cpu.core.1"], vec![0.25, 0.75]),
            (vec!["disk.disk0.write_mbs", "disk.disk0.read_mbs"], vec![3.5, 14.0]),
            (vec!["temp.die", "disk.disk0.write_mbs", "cpu.core.1"], vec![51.0, 3.5, 0.75]),
        ];
        for (names, values) in groups {
            let series = names.iter().map(|s| s.to_string()).collect::<Vec<_>>();
            let (_, result) = db.query_history(&series, ts, ts + 1, None).unwrap();
            for (name, value) in names.iter().zip(values) {
                assert_eq!(result[*name], [(ts, value)]);
            }
        }
    }

    #[test]
    fn history_keeps_first_blob_sample_and_respects_step() {
        let db = Db::open(Path::new(":memory:")).unwrap();
        let now = chrono::Utc::now().timestamp();
        let mut frame = Snapshot::default();
        frame.cpu.per_core = vec![0.25];
        for t in now - 2..=now {
            db.insert_sample(t, &frame).unwrap();
        }
        let series = ["cpu.core.0".into(), "disk.disk0.read_mbs".into(), "temp.cpu".into()];
        let (_, data) = db.query_history(&series, now - 2, now, Some(2)).unwrap();
        assert_eq!(data["cpu.core.0"], [(now - 2, 0.25), (now, 0.25)]);
        assert_eq!(data["disk.disk0.read_mbs"].len(), 2);
        assert_eq!(data["temp.cpu"].len(), 2);
        db.insert_sample(now + 1, &frame).unwrap();
    }
}
