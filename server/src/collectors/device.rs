//! 设备静态信息：sysctl（About 页 "This Mac" 卡）。

use crate::ffi::mach::*;
use crate::types::{Cores, DeviceInfo};

pub fn device_info() -> DeviceInfo {
    let model = sysctl_str("hw.model").unwrap_or_else(|| "Unknown".into());
    let chip = sysctl_str("machdep.cpu.brand_string").unwrap_or_else(|| "Unknown chip".into());
    let p = sysctl_u64("hw.perflevel0.physicalcpu").unwrap_or(0) as u32;
    let e = sysctl_u64("hw.perflevel1.physicalcpu").unwrap_or(0) as u32;
    let ncpu = sysctl_u64("hw.ncpu").unwrap_or(0) as u32;
    let ram = sysctl_u64("hw.memsize").unwrap_or(0);
    let os_ver = sysctl_str("kern.osproductversion").unwrap_or_else(|| "?".into());
    // uptime：kern.boottime = struct timeval { sec, usec }
    let uptime_s = boottime().map(|bt| (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() - bt).max(0)).unwrap_or(0);

    DeviceInfo {
        model,
        chip,
        cores: Cores { p: if p > 0 { p } else { ncpu }, e },
        ram_gb: ram as f64 / 1e9,
        os: format!("macOS {}", os_ver),
        uptime_s,
    }
}

fn boottime() -> Option<u64> {
    let c = std::ffi::CString::new("kern.boottime").ok()?;
    // struct timeval { time_t sec (i64); susec_t usec (i64); } on 64-bit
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