//! Temperature and health of each SSD, without sudo: `smartctl -j -x diskN`.
//! Scanned every 60 s (SMART data and disk temperature do not need 1 Hz). Without smartctl it falls back to
//! system_profiler (model / serial / capacity / "Verified", no numbers) and the diagnostics suggest installing it.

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

/// Finds smartctl. PATH is not enough: an app started from Finder or a LaunchAgent has only
/// /usr/bin:/bin:/usr/sbin:/sbin in its PATH, without the Homebrew directories, so `which smartctl` works
/// in a terminal and never in the packaged app.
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
    // Fallback: PATH, for a run from a terminal.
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

    // The 1 Hz tick only reads the cache. The next scan starts 60 s after the previous one finishes; scans
    // never overlap.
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

    /// Fallback: system_profiler SPNVMeDataType (model / serial / capacity / BSD name / "Verified"; no
    /// temperature or health numbers).
    fn scan_system_profiler() -> Vec<SsdInfo> {
        let Ok(output) = run("/usr/sbin/system_profiler", &["SPNVMeDataType", "-json"], Duration::from_secs(15))
        else {
            return Vec::new();
        };
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
            return Vec::new();
        };
        parse_system_profiler_nvme(&v)
    }
}

/// `system_profiler SPNVMeDataType -json` → one entry per NVMe disk (model / serial / firmware / SMART
/// verdict only; no temperature or health numbers).
///
/// The structure has two levels: the top-level array holds controllers ("Apple SSD Controller" /
/// "Generic SSD Controller"), and the disks are in each controller's `_items`. Key names use underscores
/// (`bsd_name` / `device_model` / `device_serial` / `device_revision` / `smart_status`). The front end
/// matches SMART data to disks by BSD name, so an entry without one would show every disk as "no SMART".
pub fn parse_system_profiler_nvme(v: &serde_json::Value) -> Vec<SsdInfo> {
    let text = |d: &serde_json::Value, keys: &[&str]| -> String {
        keys.iter().find_map(|k| d.get(*k).and_then(|x| x.as_str())).unwrap_or("").to_string()
    };
    let mut out = Vec::new();
    let Some(top) = v.get("SPNVMeDataType").and_then(|x| x.as_array()) else { return out };
    for entry in top {
        // A controller → the disks under it. An entry without `_items` is treated as a disk itself.
        let disks: Vec<&serde_json::Value> = match entry.get("_items").and_then(|x| x.as_array()) {
            Some(items) => items.iter().collect(),
            None => vec![entry],
        };
        for d in disks {
            let bsd = text(d, &["bsd_name", "bsd-name"]);
            if bsd.is_empty() {
                continue; // an entry that matches no disk is useless
            }
            let model = Some(text(d, &["device_model", "_name"])).filter(|m| !m.is_empty()).unwrap_or_else(|| "NVMe".into());
            let smart = text(d, &["smart_status", "smart-status"]);
            let overall = if smart.contains("Verified") || smart.contains("OK") {
                "PASSED".to_string()
            } else if smart.contains("Failing") || smart.contains("Fail") {
                "FAILED".to_string()
            } else {
                smart
            };
            out.push(SsdInfo {
                report: Some(std::sync::Arc::new(d.clone())),
                bsd: bsd.trim_start_matches("/dev/").to_string(),
                model,
                serial: text(d, &["device_serial", "serial-number"]),
                fw: text(d, &["device_revision", "firmware-version"]),
                temp_c: None,
                pct_used: None,
                available_spare: None,
                poh: None,
                tb_read: None,
                tb_written: None,
                media_errors: None,
                critical_warning: None,
                life_pct: None,
                overall,
            });
        }
    }
    out
}

/// Device types to try in order when the bare probe (`smartctl -j -x diskN`) cannot detect the device type
/// or returns no SMART data. sat = USB-SATA/ATAPI bridges (the most common external SSD enclosures); the
/// rest are vendor-specific USB bridge types. The bare probe works through a bridge with full passthrough,
/// but not through every enclosure.
const BRIDGE_TYPES: [&str; 5] = ["sat", "usbjmicron", "sntasmedia", "usbcypress", "usbprolific"];

fn query_disk(smartctl: &str, bsd: &str) -> Option<SsdInfo> {
    query_disk_with(bsd, |bsd, extra| {
        let mut args = vec!["-j", "-x"];
        args.extend_from_slice(extra);
        args.push(bsd);
        // On a timeout or a failed start, skip this disk so the bridge chain does not wait again.
        // A non-zero exit can still carry SMART data.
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

fn physical_disks() -> Option<Vec<String>> {
    let output = run("/usr/sbin/diskutil", &["list"], Duration::from_secs(10)).ok()?;
    if !output.status.success() {
        return None;
    }
    Some(physical_disks_in(&String::from_utf8_lossy(&output.stdout)))
}

/// `diskutil list` text → device paths of the physical whole disks. A header looks like
/// "/dev/disk0 (internal, physical):". diskutil on early Apple Silicon writes only "(internal):" for the
/// internal disk, which counts too; synthesized disks and disk images do not.
fn physical_disks_in(text: &str) -> Vec<String> {
    let mut disks: Vec<String> = text
        .lines()
        .filter_map(super::disk::list_header)
        .filter(|(_, attrs)| super::disk::header_is_physical(attrs))
        .map(|(name, _)| format!("/dev/{}", name))
        .collect();
    disks.dedup();
    disks
}

/// `smartctl -j -x` JSON → SsdInfo. NVMe uses nvme_smart_health_information_log; SATA uses
/// ata_smart_attributes (temperature and power-on time are in the generic top-level fields).
/// A disk with no SMART data at all (typically a USB enclosure: macOS does not forward SMART commands)
/// gives None, not an empty record marked FAILED.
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
    // Remaining life: NVMe = 100 − percentage used. SATA uses the normalised value of a vendor wear attribute
    // (100 when new, falling with wear): 177 Wear_Leveling_Count (Samsung), 231 SSD_Life_Left,
    // 233 Media_Wearout_Indicator (Intel), 202 Percent_Lifetime_Remain (Crucial / Micron), 169 Remaining_Lifetime_Perc.
    let life_pct = pct_used
        .map(|p| (100.0 - p).max(0.0))
        .or_else(|| [177u64, 231, 233, 202, 169].iter().find_map(|id| attr_norm(*id)).filter(|x| (0.0..=100.0).contains(x)));
    let poh = f(log.and_then(|l| l.get("power_on_hours"))).or_else(|| f(v.get("power_on_time").and_then(|t| t.get("hours"))));
    // NVMe: data_units × 1000 × 512 B. SATA: 241 / 242 Total_LBAs_Written / Read × logical block size.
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
    use super::{parse_smartctl, parse_system_profiler_nvme, physical_disks_in, query_disk_with, Duration, Instant, SsdCollector};
    use serde_json::json;

    #[test]
    fn system_profiler_fallback_finds_the_disks_under_their_controllers() {
        // Real output of `system_profiler SPNVMeDataType -json` on macOS 27.2 (serial numbers and volume names
        // replaced): controllers at the top level, disks in `_items`, key names with underscores.
        let v: serde_json::Value = serde_json::from_str(include_str!("fixtures/system_profiler_nvme_macos27.json")).unwrap();
        let disks = parse_system_profiler_nvme(&v);
        assert_eq!(disks.len(), 2);
        let d0 = &disks[0];
        assert_eq!(d0.bsd, "disk0"); // the front end matches SMART data to a disk card by this name
        assert_eq!(d0.model, "APPLE SSD AP1024Z"); // not the controller name "Apple SSD Controller"
        assert_eq!(d0.fw, "241.40.4");
        assert_eq!(d0.serial, "REDACTED0001");
        assert_eq!(d0.overall, "PASSED");
        assert_eq!((d0.temp_c, d0.life_pct), (None, None)); // this path gives no numbers
        assert_eq!(disks[1].bsd, "disk4");
        assert_eq!(disks[1].model, "Samsung SSD 970 PRO 512GB");

        // A SMART verdict other than Verified: Failing → FAILED (the only word the front end marks red).
        let v = json!({ "SPNVMeDataType": [ { "_name": "Apple SSD Controller", "_items": [
            { "_name": "APPLE SSD AP0256Q", "bsd_name": "disk0", "device_model": "APPLE SSD AP0256Q", "smart_status": "Failing" }
        ] } ] });
        assert_eq!(parse_system_profiler_nvme(&v)[0].overall, "FAILED");
        // An entry without a BSD name (it matches no disk) is dropped; an unknown structure → empty.
        let v = json!({ "SPNVMeDataType": [ { "_name": "Apple SSD Controller" } ] });
        assert!(parse_system_profiler_nvme(&v).is_empty());
        assert!(parse_system_profiler_nvme(&json!({})).is_empty());
    }

    #[test]
    fn physical_disks_from_diskutil_list_headers() {
        // A 256 GB M1 Mac mini + one external disk + one mounted disk image.
        let text = include_str!("fixtures/diskutil_list_m1_mini.txt");
        assert_eq!(physical_disks_in(text), vec!["/dev/disk0", "/dev/disk4"]);
        // Apple Silicon on macOS 11 / 12: the internal disk's header has no "physical".
        let old = "/dev/disk0 (internal):\n   0: GUID_partition_scheme 251.0 GB disk0\n\
                   /dev/disk3 (synthesized):\n   0: APFS Container Scheme - +245.1 GB disk3\n\
                   /dev/disk5 (disk image):\n   0: GUID_partition_scheme +1.2 GB disk5\n";
        assert_eq!(physical_disks_in(old), vec!["/dev/disk0"]);
    }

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
        // Samsung 860 EVO (SATA): no NVMe log; everything comes from the ATA attributes and top-level fields.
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
        // A USB enclosure: smartctl only reports that it cannot open the device; there is no SMART field.
        let v = json!({ "smartctl": { "exit_status": 2, "messages": [{ "string": "Unable to detect device type" }] } });
        assert!(parse_smartctl("disk4", &v).is_none());
        // A model name only, with no SMART verdict or data: no entry either.
        let v = json!({ "model_name": "Some Bridge", "smartctl": { "exit_status": 4 } });
        assert!(parse_smartctl("disk4", &v).is_none());
    }

    #[test]
    fn bridge_fallback_when_bare_probe_fails() {
        // The bare probe cannot detect the device type (typical for a USB bridge without passthrough) → `-d sat` succeeds.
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
        assert_eq!(calls[0], ("/dev/disk5".to_string(), "".to_string())); // the bare probe first
        assert_eq!(calls[1], ("/dev/disk5".to_string(), "-d sat".to_string())); // the first bridge type succeeds
    }

    #[test]
    fn bare_probe_success_skips_bridge_chain() {
        // The bare probe succeeds (a USB NVMe bridge with full passthrough) → no bridge type is tried.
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
        // A disk with no SMART at all: the bare probe and the 5 bridge types return nothing → None (no empty record).
        let calls = std::cell::RefCell::new(0);
        let s = query_disk_with("/dev/disk9", |_, _| {
            *calls.borrow_mut() += 1;
            Ok(Some(json!({ "smartctl": { "exit_status": 2 } })))
        });
        assert!(s.is_none());
        assert_eq!(*calls.borrow(), 6); // 1 bare + 5 bridge types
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
