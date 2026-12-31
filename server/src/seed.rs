//! `vitalsd --seed-fixture Nd`: writes N days of synthetic tiered history for tests.
//! It holds a day/night curve, one thermal-throttle event (temperature spike, P cores slowed), one memory
//! pressure episode (warn → critical), a 2 h gap (sleep), service start/stop/restart annotations, and one
//! point and one region annotation. A window of 60 d or more covers the end of DST in New York (2026-11-01).

use std::path::Path;

use rusqlite::{params, Connection};

use crate::store::Db;

pub fn run_seed(days: i64) -> anyhow::Result<()> {
    let dir = crate::app_support_dir()?;
    let db_path = dir.join("vitals.db");
    Db::open(&db_path)?; // creates the tables
    // A one-off bulk write, so it bypasses `Db`'s public API.
    let conn = Connection::open(&db_path)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;

    let now = chrono::Utc::now().timestamp();
    let start = now - days * 86400;

    let span = (now - start) as f64;
    let throttle_t = start + (span * 0.35) as i64;
    let pressure_t = start + (span * 0.62) as i64;
    let sleep_gap_t = start + (span * 0.80) as i64;
    let dst_t = chrono::DateTime::<chrono::Utc>::from_timestamp(1793505600, 0)
        .map(|d| d.timestamp())
        .unwrap_or(now - span as i64 / 2); // 2026-11-01 04:00 UTC: local midnight on the day DST ends in New York

    let eprintln = |msg: &str| eprintln!("[seed] {}", msg);
    eprintln(&format!("window {} → {} ({}d), throttle@{}, pressure@{}, gap@{}, dst~{}", start, now, days, throttle_t, pressure_t, sleep_gap_t, dst_t));

    #[allow(clippy::type_complexity)]
    fn synth(ts: i64, throttle_t: i64, pressure_t: i64, sleep_gap_t: i64) -> Option<Vec<rusqlite::types::Value>> {
        if ts >= sleep_gap_t && ts < sleep_gap_t + 7200 {
            return None;
        }
        let dt = chrono::DateTime::<chrono::Utc>::from_timestamp(ts, 0)?;
        // Rough EST/EDT offset (−5 from November, −4 before): the day/night curve follows local time.
        let local_hour = ((dt.timestamp() / 3600 + if ts > 1793505600 { -5 } else { -4 }) % 24 + 24) % 24;
        let work = if (9..19).contains(&local_hour) { 1.0 } else { 0.25 };
        let wave = (std::f64::consts::PI * (local_hour as f64 - 6.0) / 14.0).sin().max(0.0);
        let noise = ((ts * 2654435761) % 1000) as f64 / 1000.0; // deterministic pseudo-noise
        let mut util = 0.04 + 0.30 * work * wave + 0.08 * noise;

        // Thermal throttle: for ±20 min the temperature spikes to ~102 °C and the P cores slow down.
        let in_throttle = ts >= throttle_t - 1200 && ts <= throttle_t + 1200;
        let mut temp = 38.0 + util * 42.0 + noise * 3.0;
        let mut p_res = util * 0.9 + 0.02;
        let mut e_res = util * 0.15 + 0.01;
        if in_throttle {
            let phase = (ts - (throttle_t - 1200)) as f64 / 2400.0; // 0..1
            let spike = (std::f64::consts::PI * phase).sin(); // 0→1→0
            util = (util + 0.55 * spike).min(1.0);
            temp = 96.0 + 7.0 * spike;
            p_res = (p_res * (1.0 - 0.75 * spike)).max(0.02);
            e_res += 0.1 * spike;
        }

        // Memory pressure: for ±90 min, warn → critical; used memory climbs to ~58 GB and swap grows.
        let in_pressure = ts >= pressure_t - 5400 && ts <= pressure_t + 5400;
        let mut mem_used = 18.0 + 6.0 * wave + 2.0 * noise;
        let mut pressure_lvl = 0;
        let mut swap = 0.5 + noise;
        let mut compressed = 1.2 + noise;
        if in_pressure {
            let phase = (ts - (pressure_t - 5400)) as f64 / 10800.0;
            let ramp = (std::f64::consts::PI * phase).sin();
            mem_used = 20.0 + 38.0 * ramp;
            pressure_lvl = if ramp > 0.75 { 2 } else if ramp > 0.35 { 1 } else { 0 };
            swap = 0.5 + 6.0 * ramp;
            compressed = 1.2 + 3.5 * ramp;
        }

        let package_w = if in_throttle { 24.0 + 8.0 * noise } else { 2.5 + util * 18.0 + noise };
        let gpu_power = 0.4 + util * 6.0 + noise * 0.5;
        let ane_power = 0.1 + noise * 0.3;
        let disk_r = 2.0 + noise * 30.0 + if (ts / 600) % 37 == 0 { 400.0 } else { 0.0 };
        let disk_w = 1.5 + noise * 20.0 + if (ts / 900) % 53 == 0 { 900.0 } else { 0.0 };
        let net_rx = 0.5 + noise * 8.0;
        let net_tx = 0.2 + noise * 3.0;
        let cycle_day = (ts / 86400) % 3;
        let charging = if cycle_day == 0 && (ts % 86400) < 40000 { 1 } else { 0 };
        let batt_pct = 0.3 + 0.6 * (((ts % 172800) as f64) / 172800.0);
        let self_cpu = 0.003 + noise * 0.002;
        let self_rss = 9.5 + noise;
        let gpu_temp = temp - 6.0 - noise * 2.0;

        let cores: Vec<f64> = (0..16)
            .map(|i| {
                let cluster = if i < 4 { e_res } else { p_res };
                (cluster + ((ts + i * 7919) % 100) as f64 / 900.0).min(1.0)
            })
            .collect();
        let temps = serde_json::json!([
            {"name": "tdie0", "temp_c": temp, "group": "cpu"},
            {"name": "tdie1", "temp_c": temp - 1.5, "group": "cpu"},
            {"name": "tdev0", "temp_c": gpu_temp, "group": "gpu"},
        ]);

        Some(vec![
            ts.into(),
            util.into(),
            p_res.into(),
            e_res.into(),
            temp.into(),
            package_w.into(),
            // gpu_util: no source on macOS 27
            rusqlite::types::Value::Null,
            gpu_power.into(),
            gpu_temp.into(),
            rusqlite::types::Value::Null, // ane_util
            ane_power.into(),
            mem_used.into(),
            pressure_lvl.into(),
            swap.into(),
            compressed.into(),
            disk_r.into(),
            disk_w.into(),
            net_rx.into(),
            net_tx.into(),
            batt_pct.into(),
            charging.into(),
            rusqlite::types::Value::Null, // fan_rpm
            self_cpu.into(),
            self_rss.into(),
            serde_json::to_string(&cores).unwrap().into(),
            serde_json::to_string(&temps).unwrap().into(),
        ])
    }

    let cols = "INSERT OR REPLACE INTO {} (ts, cpu_util, cpu_p_res, cpu_e_res, cpu_temp, package_w, gpu_util, gpu_power, gpu_temp, ane_util, ane_power, mem_used_gb, mem_pressure, swap_gb, compressed_gb, disk_r_mbs, disk_w_mbs, net_rx_mbs, net_tx_mbs, batt_pct, batt_charging, fan_rpm, self_cpu, self_rss, per_core, temps) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26)";

    let s1_start = now - 86400;
    let mut n1 = 0usize;
    {
        let mut stmt = conn.prepare(&cols.replace("{}", "samples_1s"))?;
        let mut ts = s1_start;
        while ts <= now {
            if let Some(vals) = synth(ts, throttle_t, pressure_t, sleep_gap_t) {
                stmt.execute(rusqlite::params_from_iter(vals))?;
                n1 += 1;
            }
            ts += 1;
        }
    }
    eprintln!("samples_1s: {} rows", n1);

    let mut n60 = 0usize;
    {
        let mut stmt = conn.prepare(&cols.replace("{}", "samples_1m"))?;
        let mut ts = start - (start % 60);
        while ts <= now {
            if let Some(vals) = synth(ts, throttle_t, pressure_t, sleep_gap_t) {
                stmt.execute(rusqlite::params_from_iter(vals))?;
                n60 += 1;
            }
            ts += 60;
        }
    }
    eprintln!("samples_1m: {} rows", n60);

    let mut n300 = 0usize;
    {
        let mut stmt = conn.prepare(&cols.replace("{}", "samples_5m"))?;
        let mut ts = start - (start % 300);
        while ts <= now {
            if let Some(vals) = synth(ts, throttle_t, pressure_t, sleep_gap_t) {
                stmt.execute(rusqlite::params_from_iter(vals))?;
                n300 += 1;
            }
            ts += 300;
        }
    }
    eprintln!("samples_5m: {} rows", n300);

    let annos = [
        (start + 60, "vitalsd started (fixture)", "service", None, None, "manual"),
        (start + span as i64 / 4, "vitalsd stopped (fixture)", "service", None, None, "manual"),
        (start + span as i64 / 4 + 120, "vitalsd restarted (fixture)", "service", None, None, "manual"),
        (now - span as i64 / 3, "手动测试注释：编译日", "", None, None, "manual"),
        (now - span as i64 / 5, "区域注释：夜间批量备份窗口", "", Some(now - span as i64 / 5 - 3600), Some(now - span as i64 / 5 + 3600), "manual"),
    ];
    for (ts, text, tags, rf, rt, kind) in annos {
        conn.execute(
            "INSERT INTO annotations (ts, text, tags, region_from, region_to, kind) VALUES (?1,?2,?3,?4,?5,?6)",
            params![ts, text, tags, rf, rt, kind],
        )?;
    }
    eprintln!("annotations: {} rows (含 DST 周覆盖: {})", annos.len(), dst_t);

    let _ = Path::new(&db_path);
    Ok(())
}