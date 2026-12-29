//! 每块 SSD 温度+健康（FEATURE-ROADMAP R2.2 专节）。零 sudo：`smartctl -j -a diskN`。
//! 60s 慢 tick（SMART/盘温不需 1Hz）。无 smartctl → 降级 system_profiler（model/serial/容量/Verified，无数字）。
//! 可选依赖模式同 powermetrics：没装就诊断卡提示安装。

use std::time::{Duration, Instant};

use crate::types::SsdInfo;

const RESCAN: Duration = Duration::from_secs(60);

pub struct SsdCollector {
    cached: Vec<SsdInfo>,
    last: Option<Instant>,
    /// smartctl 绝对路径；None = 没装
    smartctl: Option<String>,
    detail: String,
}

/// 找 smartctl。**不能靠 PATH**：从 Finder / LaunchAgent 启动的 App 的 PATH 只有
/// /usr/bin:/bin:/usr/sbin:/sbin，Homebrew 的目录不在里面——以前用 `which smartctl`，
/// 终端里跑能找到、打包成 App 后永远找不到，SMART 信息整块消失。
pub fn find_smartctl() -> Option<String> {
    const CANDIDATES: [&str; 6] = [
        "/opt/homebrew/bin/smartctl",
        "/opt/homebrew/sbin/smartctl",
        "/usr/local/bin/smartctl",
        "/usr/local/sbin/smartctl",
        "/opt/local/sbin/smartctl",
        "/opt/local/bin/smartctl",
    ];
    if let Some(p) = CANDIDATES.iter().find(|p| std::path::Path::new(p).exists()) {
        return Some(p.to_string());
    }
    // 兜底：PATH 里有就用（终端启动时）
    let out = std::process::Command::new("/usr/bin/which").arg("smartctl").output().ok()?;
    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.status.success() && !p.is_empty() { Some(p) } else { None }
}

impl SsdCollector {
    pub fn new() -> Self {
        let smartctl = find_smartctl();
        let detail = match &smartctl {
            Some(p) => format!("smartctl at {}", p),
            None => "smartctl not installed — brew install smartmontools".into(),
        };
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
        let Some(smartctl) = &self.smartctl else {
            return self.scan_system_profiler();
        };
        let mut out = Vec::new();
        for bsd in physical_disks() {
            let Ok(output) = std::process::Command::new(smartctl).args(["-j", "-a", &bsd]).output() else {
                continue;
            };
            // smartctl 退出码非 0 也常带有效 JSON（NVMe prefail/阈值告警 → exit 4）；只认 stdout
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
                continue;
            };
            if let Some(info) = parse_smartctl(bsd.trim_start_matches("/dev/"), &v) {
                out.push(info);
            }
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
                    life_pct: None,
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

/// smartctl -j -a 的 JSON → SsdInfo。NVMe 读 nvme_smart_health_information_log；
/// SATA 读 ata_smart_attributes（温度/通电时间在顶层通用字段）。
/// 盘没给出任何 SMART 数据（典型：USB 硬盘盒，macOS 不转发 SMART 命令）→ None，
/// 不再塞一条全空且标着 FAILED 的记录。
pub fn parse_smartctl(bsd: &str, v: &serde_json::Value) -> Option<SsdInfo> {
    let f = |x: Option<&serde_json::Value>| x.and_then(|x| x.as_f64());
    let model = v.get("model_name").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let serial = v.get("serial_number").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let fw = v.get("firmware_version").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let overall = match v.get("smart_status").and_then(|s| s.get("passed")).and_then(|p| p.as_bool()) {
        Some(true) => "PASSED",
        Some(false) => "FAILED",
        None => "",
    };
    let log = v.get("nvme_smart_health_information_log");
    let attrs: Vec<&serde_json::Value> = v
        .get("ata_smart_attributes")
        .and_then(|a| a.get("table"))
        .and_then(|t| t.as_array())
        .map(|t| t.iter().collect())
        .unwrap_or_default();
    let attr = |id: u64| attrs.iter().find(|a| a.get("id").and_then(|i| i.as_u64()) == Some(id)).copied();
    let attr_norm = |id: u64| attr(id).and_then(|a| a.get("value")).and_then(|x| x.as_f64());
    let attr_raw = |id: u64| attr(id).and_then(|a| a.get("raw")).and_then(|r| r.get("value")).and_then(|x| x.as_f64());

    let temp = f(log.and_then(|l| l.get("temperature")))
        .or_else(|| f(v.get("temperature").and_then(|t| t.get("current"))))
        .or_else(|| attr_raw(194).map(|r| (r as u64 & 0xff) as f64))
        .or_else(|| attr_raw(190).map(|r| (r as u64 & 0xff) as f64));
    let pct_used = f(log.and_then(|l| l.get("percentage_used")));
    // 剩余寿命：NVMe = 100 − 已用；SATA 取厂商磨损属性的归一化值（100 → 新，随磨损下降）：
    // 177 Wear_Leveling_Count（三星）、231 SSD_Life_Left、233 Media_Wearout_Indicator（Intel）、
    // 202 Percent_Lifetime_Remain（Crucial/Micron）、169 Remaining_Lifetime_Perc
    let life_pct = pct_used
        .map(|p| (100.0 - p).max(0.0))
        .or_else(|| [177u64, 231, 233, 202, 169].iter().find_map(|id| attr_norm(*id)).filter(|x| (0.0..=100.0).contains(x)));
    let poh = f(log.and_then(|l| l.get("power_on_hours"))).or_else(|| f(v.get("power_on_time").and_then(|t| t.get("hours"))));
    // NVMe：data_units × 1000 × 512 B；SATA：241/242 Total_LBAs_Written/Read × 逻辑块大小
    let block = f(v.get("logical_block_size")).unwrap_or(512.0);
    let nvme_tb = |key: &str| f(log.and_then(|l| l.get(key))).map(|u| u * 1000.0 * 512.0 / 1e12);
    let tb_written = nvme_tb("data_units_written").or_else(|| attr_raw(241).map(|l| l * block / 1e12));
    let tb_read = nvme_tb("data_units_read").or_else(|| attr_raw(242).map(|l| l * block / 1e12));

    let has_data = log.is_some() || !attrs.is_empty() || temp.is_some() || !overall.is_empty();
    if !has_data {
        return None;
    }
    Some(SsdInfo {
        bsd: bsd.to_string(),
        model,
        serial,
        fw,
        temp_c: temp,
        pct_used: pct_used.or_else(|| life_pct.map(|l| 100.0 - l)),
        available_spare: f(log.and_then(|l| l.get("available_spare"))),
        poh,
        tb_read,
        tb_written,
        media_errors: f(log.and_then(|l| l.get("media_errors"))),
        critical_warning: f(log.and_then(|l| l.get("critical_warning"))),
        overall: overall.into(),
        life_pct,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_smartctl;
    use serde_json::json;

    #[test]
    fn nvme_health() {
        let v = json!({
            "model_name": "Samsung SSD 970 PRO 1TB", "serial_number": "S1", "firmware_version": "1B2QEXP7",
            "smart_status": { "passed": true },
            "nvme_smart_health_information_log": {
                "critical_warning": 0, "temperature": 41, "available_spare": 100, "percentage_used": 3,
                "data_units_read": 2000000, "data_units_written": 1000000, "power_on_hours": 1234, "media_errors": 0
            }
        });
        let s = parse_smartctl("disk6", &v).unwrap();
        assert_eq!(s.bsd, "disk6");
        assert_eq!(s.temp_c, Some(41.0));
        assert_eq!(s.life_pct, Some(97.0));
        assert_eq!(s.pct_used, Some(3.0));
        assert_eq!(s.poh, Some(1234.0));
        assert_eq!(s.overall, "PASSED");
        assert!((s.tb_written.unwrap() - 0.512).abs() < 1e-9);
    }

    #[test]
    fn sata_ssd_health_from_ata_attributes() {
        // Samsung 860 EVO（SATA）：没有 NVMe 日志，旧代码温度以外全是空
        let v = json!({
            "model_name": "Samsung SSD 860 EVO 2TB",
            "smart_status": { "passed": true },
            "logical_block_size": 512,
            "temperature": { "current": 33 },
            "power_on_time": { "hours": 8760 },
            "ata_smart_attributes": { "table": [
                { "id": 177, "name": "Wear_Leveling_Count", "value": 94, "raw": { "value": 120 } },
                { "id": 241, "name": "Total_LBAs_Written", "value": 99, "raw": { "value": 39062500000u64 } }
            ] }
        });
        let s = parse_smartctl("disk4", &v).unwrap();
        assert_eq!(s.temp_c, Some(33.0));
        assert_eq!(s.life_pct, Some(94.0));
        assert_eq!(s.pct_used, Some(6.0));
        assert_eq!(s.poh, Some(8760.0));
        assert!((s.tb_written.unwrap() - 20.0).abs() < 1e-9);
    }

    #[test]
    fn no_smart_data_is_not_reported_as_failed() {
        // USB 硬盘盒：smartctl 只回设备打不开的消息，没有任何 SMART 字段
        let v = json!({ "smartctl": { "exit_status": 2, "messages": [{ "string": "Unable to detect device type" }] } });
        assert!(parse_smartctl("disk4", &v).is_none());
        // 只有型号、没有 SMART 结论和数据：同样不算
        let v = json!({ "model_name": "Some Bridge", "smartctl": { "exit_status": 4 } });
        assert!(parse_smartctl("disk4", &v).is_none());
    }
}
