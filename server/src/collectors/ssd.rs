//! 每块 SSD 温度+健康（FEATURE-ROADMAP R2.2 专节）。零 sudo：`smartctl -j -a diskN`。
//! 60s 慢 tick（SMART/盘温不需 1Hz）。无 smartctl → 降级 system_profiler（model/serial/容量/Verified，无数字）。
//! 可选依赖模式同 powermetrics：没装就诊断卡提示安装。

use std::time::{Duration, Instant};

use crate::types::SsdInfo;

const RESCAN: Duration = Duration::from_secs(60);

pub struct SsdCollector {
    cached: Vec<SsdInfo>,
    last: Option<Instant>,
    smartctl: bool,
    detail: String,
}

impl SsdCollector {
    pub fn new() -> Self {
        let smartctl = std::process::Command::new("/usr/bin/env")
            .args(["which", "smartctl"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let detail = if smartctl { "smartctl available".into() } else { "smartctl not installed — brew install smartmontools".into() };
        Self { cached: Vec::new(), last: None, smartctl, detail }
    }

    pub fn detail(&self) -> &str {
        &self.detail
    }

    pub fn sample(&mut self) -> Vec<SsdInfo> {
        let need = match self.last {
            None => true,
            Some(t) => t.elapsed() >= RESCAN,
        };
        if need {
            self.cached = self.scan();
            self.last = Some(Instant::now());
        }
        self.cached.clone()
    }

    fn scan(&self) -> Vec<SsdInfo> {
        if !self.smartctl {
            return self.scan_system_profiler();
        }
        let mut out = Vec::new();
        for bsd in physical_disks() {
            let Ok(output) = std::process::Command::new("smartctl")
                .args(["-j", "-a", &bsd])
                .output()
            else {
                continue;
            };
            // smartctl 退出码非 0 也常带有效 JSON（NVMe prefail/阈值告警 → exit 4）；只认 stdout
            if output.stdout.is_empty() {
                continue;
            }
            let v: serde_json::Value = match serde_json::from_slice(&output.stdout) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let model = v.get("model_name").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let serial = v.get("serial_number").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let fw = v.get("firmware_version").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let overall = v.get("smart_status").and_then(|s| s.get("passed")).and_then(|p| p.as_bool()).unwrap_or(false);
            // NVMe 健康日志；SATA 走 ata_smart_attributes（温度在 temperature.smartctl 或 attributes）
            let log = v.get("nvme_smart_health_information_log");
            let temp = log.and_then(|l| l.get("temperature")).and_then(|x| x.as_f64())
                .or_else(|| v.get("temperature").and_then(|t| t.get("current")).and_then(|x| x.as_f64()));
            let pct_used = log.and_then(|l| l.get("percentage_used")).and_then(|x| x.as_f64());
            let avail = log.and_then(|l| l.get("available_spare")).and_then(|x| x.as_f64());
            let poh = log.and_then(|l| l.get("power_on_hours")).and_then(|x| x.as_f64());
            let media_errors = log.and_then(|l| l.get("media_errors")).and_then(|x| x.as_f64());
            let crit = log.and_then(|l| l.get("critical_warning")).and_then(|x| x.as_f64());
            // data_units × 1000 × 512 B → TB
            let tb = |key: &str| log.and_then(|l| l.get(key)).and_then(|x| x.as_f64()).map(|u| u * 1000.0 * 512.0 / 1e12);
            out.push(SsdInfo {
                bsd: bsd.trim_start_matches("/dev/").to_string(),
                model,
                serial,
                fw,
                temp_c: temp,
                pct_used,
                available_spare: avail,
                poh,
                tb_read: tb("data_units_read"),
                tb_written: tb("data_units_written"),
                media_errors,
                critical_warning: crit,
                overall: if overall { "PASSED".into() } else { "FAILED".into() },
            });
        }
        out
    }

    /// 降级档：system_profiler SPNVMeDataType（model/serial/容量/BSD/Verified，无数字温度/健康）
    fn scan_system_profiler(&self) -> Vec<SsdInfo> {
        let Ok(output) = std::process::Command::new("/usr/sbin/system_profiler")
            .args(["SPNVMeDataType", "-json"])
            .output()
        else {
            return Vec::new();
        };
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        // SPNVMeDataType -json → { "SPNVMeDataType": [ { ...per device... } ] }
        let arr = v.get("SPNVMeDataType").and_then(|x| x.as_array());
        if let Some(devs) = arr {
            for d in devs {
                let model = d.get("_name").and_then(|x| x.as_str()).unwrap_or("NVMe").to_string();
                let serial = d.get("serial-number").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let fw = d.get("firmware-version").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let BSD = d.get("bsd-name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let smart = d.get("smart-status").and_then(|x| x.as_str()).unwrap_or("");
                out.push(SsdInfo {
                    bsd: BSD.trim_start_matches("/dev/").to_string(),
                    model,
                    serial,
                    fw,
                    temp_c: None,
                    pct_used: None,
                    available_spare: None,
                    poh: None,
                    tb_read: None,
                    tb_written: None,
                    media_errors: None,
                    critical_warning: None,
                    overall: if smart.contains("Verified") || smart.contains("OK") { "PASSED".into() } else { smart.to_string() },
                });
            }
        }
        out
    }
}

/// 物理盘枚举：diskutil list 里 `(internal/external, physical)` 的 /dev/diskN（排除 sN 分区）
fn physical_disks() -> Vec<String> {
    let Ok(output) = std::process::Command::new("/usr/sbin/diskutil").arg("list").output() else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut disks = Vec::new();
    for line in text.lines() {
        if !line.contains("physical)") {
            continue;
        }
        // 形如 "/dev/disk0 (internal, physical):" → 取 disk 后纯数字的整盘名
        if let Some(start) = line.find("/dev/disk") {
            let rest = &line[start + "/dev/".len()..];
            let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            // name 形如 "disk0"（整盘）或 "disk0s1"（分区，排除）
            if name.starts_with("disk") && name[4..].chars().all(|c| c.is_ascii_digit()) && !name[4..].is_empty() {
                disks.push(format!("/dev/{}", name));
            }
        }
    }
    disks.dedup();
    disks
}