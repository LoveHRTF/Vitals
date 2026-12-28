//! 设备静态信息：sysctl + IORegistry + statfs + CGDisplay（About 页「本机配置」面板）。

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::ffi::mach::*;
use crate::types::{Cores, DeviceInfo};

extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayPixelsWide(display: u32) -> usize;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
}

pub fn device_info() -> DeviceInfo {
    let model = sysctl_str("hw.model").unwrap_or_else(|| "Unknown".into());
    let chip = sysctl_str("machdep.cpu.brand_string").unwrap_or_else(|| "Unknown chip".into());
    let p = sysctl_u64("hw.perflevel0.physicalcpu").unwrap_or(0) as u32;
    let e = sysctl_u64("hw.perflevel1.physicalcpu").unwrap_or(0) as u32;
    let ncpu = sysctl_u64("hw.ncpu").unwrap_or(0) as u32;
    let ram = sysctl_u64("hw.memsize").unwrap_or(0);
    let os_ver = sysctl_str("kern.osproductversion").unwrap_or_else(|| "?".into());
    let uptime_s = boottime().map(|bt| (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() - bt).max(0)).unwrap_or(0);

    DeviceInfo {
        model,
        chip,
        cores: Cores { p: if p > 0 { p } else { ncpu }, e },
        ram_gb: ram as f64 / 1073741824.0, // GiB，对齐 macOS 64 GB 约定
        os: format!("macOS {}", os_ver),
        uptime_s,
        serial: platform_serial().unwrap_or_default(),
        computer_name: computer_name().unwrap_or_default(),
        os_build: os_build().unwrap_or_default(),
        storage_total_gb: storage_total(),
        storage_free_gb: storage_free(),
        display_w: unsafe { CGDisplayPixelsWide(CGMainDisplayID()) as u32 },
        display_h: unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) as u32 },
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
    let out = std::process::Command::new(args[0]).args(&args[1..]).output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        None
    }
}

/// 根卷容量/可用（statfs）
fn statfs_root() -> Option<(f64, f64)> {
    unsafe {
        let mut buf: libc::statfs = std::mem::zeroed();
        let path = std::ffi::CString::new("/").ok()?;
        if libc::statfs(path.as_ptr(), &mut buf) != 0 {
            return None;
        }
        let bs = buf.f_bsize as f64;
        let total = buf.f_blocks as f64 * bs;
        let free = buf.f_bavail as f64 * bs;
        Some((total / 1e9, free / 1e9))
    }
}

fn storage_total() -> f64 {
    statfs_root().map(|(t, _)| t).unwrap_or(0.0)
}
fn storage_free() -> f64 {
    statfs_root().map(|(_, f)| f).unwrap_or(0.0)
}