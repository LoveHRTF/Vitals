//! 每块 SSD 温度+健康（FEATURE-ROADMAP R2.2 专节）。零 sudo：`smartctl -j -x diskN`。
//! 60s 慢 tick（SMART/盘温不需 1Hz）。无 smartctl → 降级 system_profiler（model/serial/容量/Verified，无数字）。
//! 可选依赖模式同 powermetrics：没装就诊断卡提示安装。

use std::time::{Duration, Instant};

use super::command::run;
use crate::types::SsdInfo;

const RESCAN: Duration = Duration::from_secs(60);

pub struct SsdCollector {
    cached: Vec<SsdInfo>,
    last: Option<Instant>,
    worker: Option<std::thread::JoinHandle<(Vec<SsdInfo>, String)>>,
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
    use std::os::unix::fs::PermissionsExt;
    let executable = |path: &std::path::Path| {
        path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    if let Some(p) = CANDIDATES.iter().find(|p| executable(std::path::Path::new(p))) {
        return Some(p.to_string());
    }
    // 兜底：PATH 里有就用（终端启动时）
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("smartctl"))
        .find(|path| path.is_absolute() && executable(path))
        .map(|path| path.to_string_lossy().into_owned())
}

impl SsdCollector {
    pub fn new() -> Self {
        Self { cached: Vec::new(), last: None, worker: None, detail: "SSD scan in progress".into() }
    }

    pub fn detail(&self) -> &str {
        &self.detail
    }

    // 1Hz 采集只读缓存。每次扫描完成后等 60 秒，不并发启动第二轮。
    pub fn sample(&mut self) -> Vec<SsdInfo> {
        if let Some(worker) = &self.worker {
            if worker.is_finished() {
                let result = self.worker.take().unwrap().join();
                (self.cached, self.detail) = result.unwrap_or_else(|_| (vec![], "SSD scan failed".into()));
                self.last = Some(Instant::now());
            }
        } else if self.last.is_none_or(|t| t.elapsed() >= RESCAN) {
            match std::thread::Builder::new().name("ssd-scan".into()).spawn(Self::scan) {
                Ok(worker) => self.worker = Some(worker),
                Err(err) => {
                    self.detail = err.to_string();
                    self.last = Some(Instant::now());
                }
            }
        }
        self.cached.clone()
    }

    fn scan() -> (Vec<SsdInfo>, String) {
        let Some(smartctl) = find_smartctl() else {
            let devices = Self::scan_system_profiler();
            let detail = format!("{} disks (system_profiler 60s); smartctl not installed — brew install smartmontools", devices.len());
            return (devices, detail);
        };
        let Some(disks) = physical_disks() else {
            return (vec![], "diskutil list failed or timed out".into());
        };
        let mut out = Vec::new();
        for bsd in disks {
            if let Some(info) = query_disk(&smartctl, &bsd) {
                out.push(info);
            }
        }
        let detail = format!("{} disks (smartctl 60s)", out.len());
        (out, detail)
    }

    /// 降级档：system_profiler SPNVMeDataType（model/serial/容量/BSD/Verified，无数字温度/健康）
    fn scan_system_profiler() -> Vec<SsdInfo> {
        let Ok(output) = run("/usr/sbin/system_profiler", &["SPNVMeDataType", "-json"], Duration::from_secs(15))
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
                let bsd = d.get("bsd-name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let smart = d.get("smart-status").and_then(|x| x.as_str()).unwrap_or("");
                out.push(SsdInfo {
                    report: Some(std::sync::Arc::new(d.clone())),
                    bsd: bsd.trim_start_matches("/dev/").to_string(),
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

/// USB/NVMe 桥接兜底类型链：裸探测（`smartctl -j -x diskN`）识别不出设备类型、
/// 或拿不到任何 SMART 数据时依次显式指定。sat = USB-SATA/ATAPI 桥（最常见的外置
/// SSD 盒）；其余是各家 NVMe-in-USB 桥（JMicron/祥硕/创惟/瑞昱）。本机 4 块 USB 盘
/// 裸探测全通（Apple 的 USB 桥透传完整），但换个盒子不保证——兜底链零成本兜住。
const BRIDGE_TYPES: [&str; 5] = ["sat", "usbjmicron", "sntasmedia", "usbcypress", "usbprolific"];

fn query_disk(smartctl: &str, bsd: &str) -> Option<SsdInfo> {
    query_disk_with(bsd, |bsd, extra| {
        let mut args = vec!["-j", "-x"];
        args.extend_from_slice(extra);
        args.push(bsd);
        // 超时或启动失败就跳过这块盘，避免桥接链重复等待。非零退出仍可能有 SMART 数据。
        let out = run(smartctl, &args, Duration::from_secs(5))
            .inspect_err(|err| tracing::warn!("smartctl {bsd}: {err}"))?;
        Ok(serde_json::from_slice(&out.stdout).ok())
    })
}

fn query_disk_with(
    bsd: &str,
    run: impl Fn(&str, &[&str]) -> std::io::Result<Option<serde_json::Value>>,
) -> Option<SsdInfo> {
    let name = bsd.trim_start_matches("/dev/");
    for bridge in std::iter::once(None).chain(BRIDGE_TYPES.into_iter().map(Some)) {
        let args = bridge.map(|kind| ["-d", kind]);
        let json = run(bsd, args.as_ref().map_or(&[], |a| &a[..])).ok()?;
        if let Some(info) = json.and_then(|v| parse_smartctl(name, &v)) {
            return Some(info);
        }
    }
    None
}

/// 物理盘枚举：diskutil list 里 `(internal/external, physical)` 的 /dev/diskN（排除 sN 分区）
fn physical_disks() -> Option<Vec<String>> {
    let output = run("/usr/sbin/diskutil", &["list"], Duration::from_secs(10)).ok()?;
    if !output.status.success() {
        return None;
    }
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
    Some(disks)
}

/// smartctl -j -x 的 JSON → SsdInfo。NVMe 读 nvme_smart_health_information_log；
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
        report: Some(std::sync::Arc::new(v.clone())),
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
    use super::{parse_smartctl, query_disk_with, Duration, Instant, SsdCollector};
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
        assert_eq!(s.report.as_deref(), Some(&v));
        let summary = serde_json::to_value(&s).unwrap();
        assert!(summary.get("report").is_none());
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

    #[test]
    fn bridge_fallback_when_bare_probe_fails() {
        // 裸探测识别不出设备类型（USB 桥不透传的典型输出）→ -d sat 兜底成功
        let bare = json!({ "smartctl": { "exit_status": 2, "messages": [{ "string": "Unable to detect device type" }] } });
        let sat = json!({
            "model_name": "Samsung SSD 860 EVO 1TB",
            "smart_status": { "passed": true },
            "temperature": { "current": 33 },
            "ata_smart_attributes": { "table": [ { "id": 194, "value": 90, "raw": { "value": 33 } } ] }
        });
        let calls = std::cell::RefCell::new(Vec::new());
        let s = query_disk_with("/dev/disk5", |bsd, extra| {
            calls.borrow_mut().push((bsd.to_string(), extra.join(" ")));
            Ok(if extra.is_empty() { Some(bare.clone()) }
            else if extra == ["-d", "sat"] { Some(sat.clone()) }
            else { None })
        }).unwrap();
        assert_eq!(s.bsd, "disk5");
        assert_eq!(s.temp_c, Some(33.0));
        assert_eq!(s.overall, "PASSED");
        let calls = calls.borrow();
        assert_eq!(calls[0], ("/dev/disk5".to_string(), "".to_string())); // 先裸探测
        assert_eq!(calls[1], ("/dev/disk5".to_string(), "-d sat".to_string())); // 第一个兜底类型就中
    }

    #[test]
    fn bare_probe_success_skips_bridge_chain() {
        // 裸探测直接成功（本机 USB NVMe 透传完整的情形）→ 不再多试桥接类型
        let nvme = json!({
            "model_name": "Samsung SSD 970 PRO 512GB",
            "smart_status": { "passed": true },
            "nvme_smart_health_information_log": { "temperature": 41, "percentage_used": 1, "power_on_hours": 7230 }
        });
        let calls = std::cell::RefCell::new(0);
        let s = query_disk_with("/dev/disk4", |_, _| {
            *calls.borrow_mut() += 1;
            Ok(Some(nvme.clone()))
        }).unwrap();
        assert_eq!(s.temp_c, Some(41.0));
        assert_eq!(s.life_pct, Some(99.0));
        assert_eq!(*calls.borrow(), 1);
    }

    #[test]
    fn all_probes_fail_gives_none() {
        // 真·无 SMART 的盘子：裸探测 + 5 个桥接类型全空 → None（不塞全空记录）
        let calls = std::cell::RefCell::new(0);
        let s = query_disk_with("/dev/disk9", |_, _| {
            *calls.borrow_mut() += 1;
            Ok(Some(json!({ "smartctl": { "exit_status": 2 } })))
        });
        assert!(s.is_none());
        assert_eq!(*calls.borrow(), 6); // 1 裸 + 5 桥接类型
    }

    #[test]
    fn timeout_skips_remaining_bridge_probes() {
        let calls = std::cell::Cell::new(0);
        let info = query_disk_with("/dev/disk1", |_, _| {
            calls.set(calls.get() + 1);
            Err(std::io::ErrorKind::TimedOut.into())
        });
        assert!(info.is_none());
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn sample_uses_cache_while_worker_runs_then_refreshes() {
        let mut collector = SsdCollector::new();
        let data = json!({ "temperature": { "current": 35 }, "smart_status": { "passed": true } });
        collector.cached.push(parse_smartctl("disk0", &data).unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        collector.worker = Some(std::thread::spawn(move || {
            rx.recv_timeout(Duration::from_secs(2)).unwrap();
            (vec![], "done".into())
        }));
        let id = collector.worker.as_ref().unwrap().thread().id();
        assert_eq!(collector.sample()[0].bsd, "disk0");
        assert_eq!(collector.worker.as_ref().unwrap().thread().id(), id);
        tx.send(()).unwrap();
        let start = Instant::now();
        while collector.worker.is_some() {
            assert!(start.elapsed() < Duration::from_secs(2));
            collector.sample();
            std::thread::yield_now();
        }
        assert!(collector.sample().is_empty());
        assert_eq!(collector.detail(), "done");
        assert!(collector.worker.is_none());
    }
}
