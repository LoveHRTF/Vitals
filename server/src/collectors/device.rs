//! 设备静态信息：sysctl + IORegistry + statfs + CGDisplay（About 页「本机配置」面板）。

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

/// 启动路径上的那一半：只读 sysctl / IORegistry / statfs，毫秒级。
/// 要起子进程的那几项（序列号、FileVault、时间机器、USB、系统版本号、电脑名）在 `device_details()` 里，
/// 由采集器放到后台线程去取——它们以前在这里同步执行、不带超时，而服务要等这个函数返回才开始监听端口：
/// 新机器上 system_profiler / tmutil 第一次跑得慢（或卡住）时，App 就是“打开后很久没反应，窗口是黑的”。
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
        ram_gb: ram as f64 / 1073741824.0, // GiB，对齐 macOS 64 GB 约定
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
        tm_latest: None,
        usb_devices: Vec::new(),
    }
}

/// 要起子进程才拿得到的那一半。每条命令最多等 `SLOW_CMD`，超时就当没有。
#[derive(Clone, Debug, Default)]
pub struct DeviceDetails {
    pub serial: Option<String>,
    pub computer_name: Option<String>,
    pub os_build: Option<String>,
    pub filevault: String,
    pub tm_latest: Option<String>,
    pub usb_devices: Vec<String>,
}

const SLOW_CMD: std::time::Duration = std::time::Duration::from_secs(20);

pub fn device_details() -> DeviceDetails {
    DeviceDetails {
        serial: platform_serial(),
        computer_name: computer_name(),
        os_build: os_build(),
        filevault: filevault_status(),
        tm_latest: tm_latest_backup(),
        usb_devices: usb_devices(),
    }
}

impl DeviceDetails {
    /// 取到的才覆盖：超时 / 失败的项保留启动时的值
    pub fn merge_into(self, device: &mut DeviceInfo) {
        if let Some(v) = self.serial { device.serial = v; }
        if let Some(v) = self.computer_name { device.computer_name = v; }
        if let Some(v) = self.os_build { device.os_build = v; }
        device.filevault = self.filevault;
        device.tm_latest = self.tm_latest;
        device.usb_devices = self.usb_devices;
    }
}

/// 产品名：设备树 `/product` 的 `product-name`（M1 起都有）。机型标识从 M2 开始不再带产品线
/// （"Mac14,2"），要区分 Air / Pro / mini 只能看这个。
pub fn product_name() -> String {
    let entry = io_entry_from_path("IODeviceTree:/product");
    if entry == 0 {
        return String::new();
    }
    let name = io_entry_string(entry, "product-name").unwrap_or_default();
    unsafe { IOObjectRelease(entry) };
    name
}

/// 主显刷新率（R2.3）：CGDisplayCopyDisplayMode → GetRefreshRate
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

/// FileVault（fdesetup status："FileVault is On."）
fn filevault_status() -> String {
    match run_capture(&[ "/usr/bin/fdesetup", "status" ]) {
        Some(s) if s.contains("On") => "On".into(),
        Some(s) if s.contains("Off") => "Off".into(),
        _ => String::new(),
    }
}

/// Time Machine 最近备份（需 Full Disk Access；无 → None，前端 "—"）
fn tm_latest_backup() -> Option<String> {
    let out = super::command::run("/usr/bin/tmutil", &["latestbackup"], SLOW_CMD).ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() || s.contains("requires") || s.contains("No") {
        None
    } else {
        Some(s)
    }
}

/// USB 设备名（system_profiler SPUSBDataType -json → ProductName 递归收集）
fn usb_devices() -> Vec<String> {
    let Ok(out) = super::command::run("/usr/sbin/system_profiler", &["SPUSBDataType", "-json"], SLOW_CMD) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    fn walk(v: &serde_json::Value, names: &mut Vec<String>) {
        if let Some(arr) = v.as_array() {
            for x in arr {
                walk(x, names);
            }
        } else if let Some(obj) = v.as_object() {
            if let Some(p) = obj.get("ProductName").and_then(|x| x.as_str()) {
                names.push(p.to_string());
            }
            for x in obj.values() {
                walk(x, names);
            }
        }
    }
    walk(&v, &mut names);
    names.dedup();
    names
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

/// 序列号：system_profiler SPHardwareDataType（Apple Silicon macOS 27 上 IOPlatform
/// 注册表的 IOPlatformSerialNumber 为空，system_profiler 才是可靠源）。回退 IORegistry。
fn platform_serial() -> Option<String> {
    if let Some(out) = run_capture(&[ "/usr/sbin/system_profiler", "SPHardwareDataType" ]) {
        for line in out.lines() {
            if let Some(idx) = line.find("Serial Number (system):") {
                let s = line[idx + "Serial Number (system):".len()..].trim().to_string();
                if !s.is_empty() { return Some(s); }
            }
        }
    }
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

/// 电脑名称：scutil --get ComputerName（回退 kern.hostname）
fn computer_name() -> Option<String> {
    if let Some(s) = run_capture(&[ "/usr/sbin/scutil", "--get", "ComputerName" ]) {
        let t = s.trim().to_string();
        if !t.is_empty() { return Some(t); }
    }
    sysctl_str("kern.hostname")
}

/// macOS build（sw_vers -buildVersion，如 26C91）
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

/// 根卷容量/可用（statfs），字节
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

/// 可用空间取访达口径：statfs 的 f_bavail 不含可清除空间（本地快照、缓存……），
/// 访达 / 「关于本机」显示的是含可清除空间的数。只信「比 statfs 大、又不超过总容量」的值。
fn pick_free(total: u64, statfs_free: u64, important: Option<u64>) -> u64 {
    match important {
        Some(v) if v > statfs_free && v <= total => v,
        _ => statfs_free,
    }
}

/// 根卷 (总容量 GB, 可用 GB)。会做一次可能较慢的系统查询，别在 1Hz tick 里调——
/// 启动时调一次，之后由磁盘元数据扫描线程每 60s 调一次（`DiskCollector::root_storage`）。
pub(super) fn root_storage() -> Option<(f64, f64)> {
    let (total, free) = statfs_root()?;
    let important = super::disk::important_available("/", std::time::Duration::from_secs(5));
    Some((total as f64 / 1e9, pick_free(total, free, important) as f64 / 1e9))
}

/// 开机至今的秒数（kern.boottime）
pub(super) fn uptime_s() -> Option<u64> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    boottime().map(|bt| now.saturating_sub(bt))
}

#[cfg(test)]
mod tests {
    use super::pick_free;

    #[test]
    fn root_free_space_prefers_finder_figure_when_plausible() {
        // 256 GB 机型的容器 245.1 GB；statfs 说剩 18.2 GB，访达口径（含可清除）41.9 GB
        let total = 245_107_195_904;
        assert_eq!(pick_free(total, 18_200_000_000, Some(41_900_000_000)), 41_900_000_000);
        // 查不到 / 返回 0 / 比 statfs 还小 / 比整个容器还大：都用 statfs 的数
        assert_eq!(pick_free(total, 18_200_000_000, None), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(0)), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(17_000_000_000)), 18_200_000_000);
        assert_eq!(pick_free(total, 18_200_000_000, Some(300_000_000_000)), 18_200_000_000);
    }
}