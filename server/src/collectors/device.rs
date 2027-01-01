//! Static device information: sysctl, IORegistry, statfs and CGDisplay.

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::ffi::mach::*;
use crate::types::{Cores, DeviceInfo};

extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayPixelsWide(display: u32) -> usize;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetRefreshRate(mode: *mut c_void) -> f64;
    fn CGDisplayModeRelease(mode: *mut c_void);
}
use libc::c_void;

/// The half that runs on the startup path: sysctl, IORegistry and statfs only (milliseconds).
/// Everything that needs a subprocess (serial number, FileVault, OS build, computer name) is in
/// `device_details()` and runs on a background thread: the server does not listen until this function
/// returns, and system_profiler / tmutil can be slow or hang the first time they run on a new machine.
pub fn device_info() -> DeviceInfo {
    let model = sysctl_str("hw.model").unwrap_or_else(|| "Unknown".into());
    let chip = sysctl_str("machdep.cpu.brand_string").unwrap_or_else(|| "Unknown chip".into());
    let core_types = crate::collectors::cpu::core_types();
    let by_level = |lv: u32| core_types.iter().find(|t| t.level == lv).map(|t| t.count).unwrap_or(0);
    let (p, e) = (by_level(0), by_level(1));
    let ram = sysctl_u64("hw.memsize").unwrap_or(0);
    let os_ver = sysctl_str("kern.osproductversion").unwrap_or_else(|| "?".into());
    let storage = root_storage();
    let uptime_s = uptime_s().unwrap_or(0);

    DeviceInfo {
        model,
        product_name: product_name(),
        chip,
        cores: Cores { p, e },
        core_types,
        ram_gb: ram as f64 / 1073741824.0, // GiB, to match the "64 GB" that macOS shows
        os: format!("macOS {}", os_ver),
        uptime_s,
        serial: String::new(),
        computer_name: sysctl_str("kern.hostname").unwrap_or_default(),
        os_build: sysctl_str("kern.osversion").unwrap_or_default(),
        storage_total_gb: storage.map_or(0.0, |(t, _)| t),
        storage_free_gb: storage.map_or(0.0, |(_, f)| f),
        display_w: unsafe { CGDisplayPixelsWide(CGMainDisplayID()) as u32 },
        display_h: unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) as u32 },
        refresh_hz: display_refresh(),
        filevault: String::new(),
        kernel: sysctl_str("kern.osrelease").map(|v| format!("Darwin {v}")).unwrap_or_default(),
        boot_ts: boottime().unwrap_or(0),
        ..DeviceInfo::default()
    }
}

/// The half that needs subprocesses. Each command gets at most `SLOW_CMD`; a timeout counts as no value.
#[derive(Clone, Debug, Default)]
pub struct DeviceDetails {
    pub serial: Option<String>,
    pub computer_name: Option<String>,
    pub os_build: Option<String>,
    pub filevault: String,
    pub model_number: String,
    pub firmware: String,
    pub activation_lock: String,
    pub sip: String,
    pub gpu_cores: Option<u32>,
    pub metal: String,
    pub memory_type: String,
    pub memory_speed: String,
    pub memory_vendor: String,
    pub local_hostname: String,
    pub displays: Vec<crate::types::DisplayInfo>,
}

const SLOW_CMD: std::time::Duration = std::time::Duration::from_secs(20);

pub fn device_details() -> DeviceDetails {
    let hardware = profiler("SPHardwareDataType");
    let hw = hardware.as_ref().map(parse_hardware).unwrap_or_default();
    let gpu = profiler("SPDisplaysDataType").as_ref().map(parse_displays).unwrap_or_default();
    let (memory_type, memory_vendor, memory_speed) = profiler("SPMemoryDataType").as_ref().map(parse_memory).unwrap_or_default();
    DeviceDetails {
        serial: hw.serial.clone().or_else(platform_serial),
        computer_name: computer_name(),
        os_build: os_build(),
        filevault: filevault_status(),
        model_number: hw.model_number,
        firmware: hw.firmware,
        activation_lock: hw.activation_lock,
        sip: sip_status(),
        gpu_cores: gpu.cores,
        metal: gpu.metal,
        memory_type,
        memory_speed,
        memory_vendor,
        local_hostname: local_hostname(),
        displays: gpu.displays,
    }
}

impl DeviceDetails {
    /// Overwrites only what was read: items that timed out or failed keep their startup values.
    pub fn merge_into(self, device: &mut DeviceInfo) {
        if let Some(v) = self.serial { device.serial = v; }
        if let Some(v) = self.computer_name { device.computer_name = v; }
        if let Some(v) = self.os_build { device.os_build = v; }
        device.filevault = self.filevault;
        device.model_number = self.model_number;
        device.firmware = self.firmware;
        device.activation_lock = self.activation_lock;
        device.sip = self.sip;
        device.gpu_cores = self.gpu_cores;
        device.metal = self.metal;
        device.memory_type = self.memory_type;
        device.memory_speed = self.memory_speed;
        device.memory_vendor = self.memory_vendor;
        device.local_hostname = self.local_hostname;
        device.displays = self.displays;
    }
}

/// The entry array for `kind` in the output of `system_profiler <kind> -json`.
fn profiler(kind: &str) -> Option<Vec<serde_json::Value>> {
    let out = run_capture(&["/usr/sbin/system_profiler", kind, "-json"])?;
    let mut root: serde_json::Value = serde_json::from_str(&out).ok()?;
    match root.get_mut(kind).map(serde_json::Value::take) {
        Some(serde_json::Value::Array(items)) => Some(items),
        _ => None,
    }
}

#[derive(Default, Debug, PartialEq)]
struct Hardware {
    serial: Option<String>,
    model_number: String,
    firmware: String,
    activation_lock: String,
}

fn text(v: &serde_json::Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or_default().trim().to_string()
}

fn parse_hardware(items: &Vec<serde_json::Value>) -> Hardware {
    let Some(hw) = items.first() else { return Hardware::default() };
    Hardware {
        serial: Some(text(hw, "serial_number")).filter(|s| !s.is_empty()),
        model_number: text(hw, "model_number"),
        firmware: text(hw, "boot_rom_version"),
        activation_lock: match text(hw, "activation_lock_status").as_str() {
            "activation_lock_enabled" => "On".into(),
            "activation_lock_disabled" => "Off".into(),
            _ => String::new(),
        },
    }
}

#[derive(Default, Debug, PartialEq)]
struct Graphics {
    cores: Option<u32>,
    metal: String,
    displays: Vec<crate::types::DisplayInfo>,
}

/// GPU core count, Metal version, and the name, pixel resolution and refresh rate of every display.
fn parse_displays(items: &Vec<serde_json::Value>) -> Graphics {
    let mut out = Graphics::default();
    for gpu in items {
        if out.cores.is_none() {
            out.cores = text(gpu, "sppci_cores").parse().ok();
        }
        if out.metal.is_empty() {
            // "spdisplays_metal4" → "Metal 4"
            if let Some(v) = text(gpu, "spdisplays_mtlgpufamilysupport").strip_prefix("spdisplays_metal") {
                out.metal = format!("Metal {v}").trim().to_string();
            }
        }
        for d in gpu.get("spdisplays_ndrvs").and_then(|x| x.as_array()).into_iter().flatten() {
            let pixels = [text(d, "_spdisplays_pixels"), text(d, "spdisplays_pixelresolution")]
                .into_iter()
                .find(|p| p.contains(" x "))
                .unwrap_or_default()
                .replace(" x ", " × ");
            // "1671 x 1028 @ 60.00Hz"
            let hz = text(d, "_spdisplays_resolution")
                .split('@')
                .nth(1)
                .and_then(|h| h.trim().trim_end_matches("Hz").trim().parse::<f64>().ok())
                .filter(|h| *h > 0.0);
            out.displays.push(crate::types::DisplayInfo {
                name: text(d, "_name"),
                pixels,
                hz,
                main: text(d, "spdisplays_main") == "spdisplays_yes",
                builtin: text(d, "spdisplays_connection_type") == "spdisplays_internal" || text(d, "spdisplays_display_type").contains("built-in"),
            });
        }
    }
    out
}

/// Apple silicon has one entry. System Information often omits the speed.
fn parse_memory(items: &Vec<serde_json::Value>) -> (String, String, String) {
    let Some(m) = items.first() else { return Default::default() };
    let speed = text(m, "dimm_speed");
    let speed = if speed.starts_with(|c: char| c.is_ascii_digit()) { speed } else { String::new() };
    (text(m, "dimm_type"), text(m, "dimm_manufacturer"), speed)
}

/// System Integrity Protection, from `csrutil status` ("System Integrity Protection status: enabled.").
fn sip_status() -> String {
    match run_capture(&["/usr/bin/csrutil", "status"]) {
        Some(s) if s.contains("status: enabled") => "On".into(),
        Some(s) if s.contains("status: disabled") => "Off".into(),
        _ => String::new(),
    }
}

/// Bonjour host name (`scutil --get LocalHostName`) plus ".local".
fn local_hostname() -> String {
    run_capture(&["/usr/sbin/scutil", "--get", "LocalHostName"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| format!("{s}.local"))
        .unwrap_or_default()
}

/// Product name: `product-name` under `/product` in the device tree (present since M1). From M2 on, the model
/// identifier no longer names the product line ("Mac14,2"), so only this tells Air / Pro / mini apart.
pub fn product_name() -> String {
    let entry = io_entry_from_path("IODeviceTree:/product");
    if entry == 0 {
        return String::new();
    }
    let name = io_entry_string(entry, "product-name").unwrap_or_default();
    unsafe { IOObjectRelease(entry) };
    name
}

fn display_refresh() -> Option<f64> {
    unsafe {
        let mode = CGDisplayCopyDisplayMode(CGMainDisplayID());
        if mode.is_null() {
            return None;
        }
        let hz = CGDisplayModeGetRefreshRate(mode);
        CGDisplayModeRelease(mode);
        if hz > 0.0 { Some(hz) } else { None }
    }
}

/// FileVault, from `fdesetup status` ("FileVault is On.").
fn filevault_status() -> String {
    match run_capture(&[ "/usr/bin/fdesetup", "status" ]) {
        Some(s) if s.contains("On") => "On".into(),
        Some(s) if s.contains("Off") => "Off".into(),
        _ => String::new(),
    }
}

fn boottime() -> Option<u64> {
    let c = std::ffi::CString::new("kern.boottime").ok()?;
    let mut buf = [0i64; 2];
    let mut len = std::mem::size_of_val(&buf);
    let rc = unsafe {
        sysctlbyname(
            c.as_ptr(),
            buf.as_mut_ptr() as *mut libc::c_void,
            &mut len,
            std::ptr::null(),
            0,
        )
    };
    if rc == 0 {
        Some(buf[0] as u64)
    } else {
        None
    }
}

/// Fallback source for the serial number. On Apple Silicon with macOS 27 the IOPlatformSerialNumber
/// registry property is empty, so system_profiler SPHardwareDataType is the primary source.
fn platform_serial() -> Option<String> {
    unsafe {
        let svc = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, io_service_matching("IOPlatform"));
        if svc == 0 {
            return None;
        }
        let key = cfstr("IOPlatformSerialNumber");
        let val = IORegistryEntryCreateCFProperty(svc, key, std::ptr::null_mut(), 0);
        CFRelease(key);
        IOObjectRelease(svc);
        if val.is_null() {
            return None;
        }
        let s = cf_to_string(val);
        CFRelease(val);
        if s.is_empty() { None } else { Some(s) }
    }
}

fn computer_name() -> Option<String> {
    if let Some(s) = run_capture(&[ "/usr/sbin/scutil", "--get", "ComputerName" ]) {
        let t = s.trim().to_string();
        if !t.is_empty() { return Some(t); }
    }
    sysctl_str("kern.hostname")
}

/// macOS build, e.g. "26C91".
fn os_build() -> Option<String> {
    run_capture(&[ "/usr/bin/sw_vers", "-buildVersion" ]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn run_capture(args: &[&str]) -> Option<String> {
    let out = super::command::run(args[0], &args[1..], SLOW_CMD).ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        None
    }
}

/// Root volume (total, available) in bytes, from statfs.
fn statfs_root() -> Option<(u64, u64)> {
    unsafe {
        let mut buf: libc::statfs = std::mem::zeroed();
        let path = std::ffi::CString::new("/").ok()?;
        if libc::statfs(path.as_ptr(), &mut buf) != 0 {
            return None;
        }
        let bs = buf.f_bsize as u64;
        Some((buf.f_blocks as u64 * bs, buf.f_bavail as u64 * bs))
    }
}

/// Free space as Finder shows it. statfs f_bavail excludes purgeable space (local snapshots, caches…);
/// Finder and "About This Mac" include it. The value is trusted only when it is above the statfs figure
/// and not above the total.
fn pick_free(total: u64, statfs_free: u64, important: Option<u64>) -> u64 {
    match important {
        Some(v) if v > statfs_free && v <= total => v,
        _ => statfs_free,
    }
}

/// Root volume (total GB, available GB). Makes a system query that can be slow: do not call it from the 1 Hz tick.
/// Called once at startup, then every 60 s by the disk metadata scan thread (`DiskCollector::root_storage`).
pub(super) fn root_storage() -> Option<(f64, f64)> {
    let (total, free) = statfs_root()?;
    let important = super::disk::important_available("/", std::time::Duration::from_secs(5));
    Some((total as f64 / 1e9, pick_free(total, free, important) as f64 / 1e9))
}

pub(super) fn uptime_s() -> Option<u64> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    boottime().map(|bt| now.saturating_sub(bt))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn items(json: &str) -> Vec<serde_json::Value> {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn hardware_overview_is_read_from_system_profiler_json() {
        let hw = parse_hardware(&items(r#"[{"_name":"hardware_overview","activation_lock_status":"activation_lock_enabled",
            "boot_rom_version":"20457.41.3","chip_type":"Apple M5 Max","machine_model":"Mac17,14","model_number":"Z1U4000E9LL/A",
            "serial_number":"TESTSERIAL1"}]"#));
        assert_eq!(hw, Hardware {
            serial: Some("TESTSERIAL1".into()),
            model_number: "Z1U4000E9LL/A".into(),
            firmware: "20457.41.3".into(),
            activation_lock: "On".into(),
        });
        // Older systems lack these keys: every field stays empty, nothing is invented.
        assert_eq!(parse_hardware(&items(r#"[{"machine_model":"Macmini9,1"}]"#)), Hardware::default());
        assert_eq!(parse_hardware(&items("[]")), Hardware::default());
    }

    #[test]
    fn gpu_cores_metal_and_every_display_are_read() {
        let g = parse_displays(&items(r#"[{"_name":"Apple M2","spdisplays_mtlgpufamilysupport":"spdisplays_metal3","sppci_cores":"10",
            "spdisplays_ndrvs":[
              {"_name":"Color LCD","_spdisplays_pixels":"2560 x 1664","_spdisplays_resolution":"1470 x 956 @ 60.00Hz",
               "spdisplays_main":"spdisplays_yes","spdisplays_connection_type":"spdisplays_internal"},
              {"_name":"DELL U2723QE","_spdisplays_pixels":"3840 x 2160","_spdisplays_resolution":"1920 x 1080 @ 59.94Hz"},
              {"_name":"Sidecar","spdisplays_pixelresolution":"spdisplays_unknown"}
            ]}]"#));
        assert_eq!(g.cores, Some(10));
        assert_eq!(g.metal, "Metal 3");
        assert_eq!(g.displays.len(), 3);
        assert_eq!(g.displays[0], crate::types::DisplayInfo { name: "Color LCD".into(), pixels: "2560 × 1664".into(), hz: Some(60.0), main: true, builtin: true });
        assert_eq!(g.displays[1], crate::types::DisplayInfo { name: "DELL U2723QE".into(), pixels: "3840 × 2160".into(), hz: Some(59.94), main: false, builtin: false });
        // A display that reports no resolution is still listed, with an empty resolution.
        assert_eq!((g.displays[2].pixels.as_str(), g.displays[2].hz), ("", None));
        // A Mac mini / Studio with no display attached.
        let none = parse_displays(&items(r#"[{"_name":"Apple M4","sppci_cores":"10"}]"#));
        assert_eq!((none.cores, none.metal.as_str(), none.displays.len()), (Some(10), "", 0));
    }

    #[test]
    fn memory_type_vendor_and_optional_speed_are_read() {
        assert_eq!(parse_memory(&items(r#"[{"dimm_manufacturer":"Samsung","dimm_type":"LPDDR5","SPMemoryDataType":"48 GB"}]"#)), ("LPDDR5".into(), "Samsung".into(), String::new()));
        assert_eq!(parse_memory(&items(r#"[{"dimm_speed":" 3200 MHz "}]"#)).2, "3200 MHz");
        assert_eq!(parse_memory(&items(r#"[{"dimm_speed":"Unknown"}]"#)).2, "");
        assert_eq!(parse_memory(&items("[]")), Default::default());
    }

    #[test]
    fn root_free_space_prefers_finder_figure_when_plausible() {
        // 256 GB model with a 245.1 GB container: statfs says 18.2 GB free, Finder (purgeable included) 41.9 GB.
        let total = 245_107_195_904;
        assert_eq!(pick_free(total, 18_200_000_000, Some(41_900_000_000)), 41_900_000_000);
        // Missing, 0, below statfs, or above the whole container: use the statfs figure.
        assert_eq!(pick_free(total, 18_200_000_000, None), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(0)), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(17_000_000_000)), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(300_000_000_000)), 18_200_000_000);
    }
}
