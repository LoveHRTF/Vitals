//! Mach FFI: host_statistics64, host_processor_info, vm_statistics64, sysctl, rusage.

use libc::{c_char, c_int, c_void, size_t};

pub type KernReturn = c_int;
pub type MachPort = u32;
pub type Natural = u32;
pub type Integer = c_int;
pub type HostFlavor = Integer;
pub type MachMsgTypeNumber = Natural;

pub const HOST_CPU_LOAD_INFO: HostFlavor = 3;
pub const HOST_VM_INFO64: HostFlavor = 4;

pub const CPU_STATE_USER: usize = 0;
pub const CPU_STATE_SYSTEM: usize = 1;
pub const CPU_STATE_IDLE: usize = 2;
pub const CPU_STATE_NICE: usize = 3;
pub const CPU_STATE_MAX: usize = 4;

pub const PROCESSOR_CPU_LOAD_INFO: Natural = 2;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct HostCpuLoadInfo {
    pub cpu_ticks: [u32; CPU_STATE_MAX],
}

/// vm_statistics64 from mach/vm_statistics.h (rev6, every field; the trailing fields are not used).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct VmStatistics64 {
    pub free_count: u32,
    pub active_count: u32,
    pub inactive_count: u32,
    pub wire_count: u32,
    pub zero_fill_count: u64,
    pub reactivations: u64,
    pub pageins: u64,
    pub pageouts: u64,
    pub faults: u64,
    pub cow_faults: u64,
    pub lookups: u64,
    pub hits: u64,
    pub purges: u64,
    pub purgeable_count: u32,
    pub speculative_count: u32,
    pub decompressions: u64,
    pub compressions: u64,
    pub swapins: u64,
    pub swapouts: u64,
    pub compressor_page_count: u32,
    pub throttled_count: u32,
    pub external_page_count: u32,
    pub internal_page_count: u32,
    pub total_uncompressed_pages_in_compressor: u64,
    pub swapped_count: u64,
    pub total_tag_storage_pages: u64,
    pub nontag_pageable_tag_storage_pages: u64,
    pub nontag_wired_tag_storage_pages: u64,
    pub free_tag_storage_pages: u64,
    pub tag_storing_tag_storage_pages: u64,
    pub total_tagged_pages: u64,
    pub resident_tagged_pages: u64,
    pub compressed_tagged_pages: u64,
    pub tagged_compressions: u64,
    pub tagged_decompressions: u64,
    pub compressed_tag_storage_bytes: u64,
    pub speculative_pages_created: u64,
    pub speculative_pages_activated: u64,
    pub swap_count: u64,
    pub empty_tag_storing_tag_storage_pages: u64,
    pub executable_count: u64,
    pub shared_region_count: u64,
    pub boot_stolen_count: u64,
    pub secluded_count: u64,
    pub active_internal_count: u64,
    pub inactive_internal_count: u64,
    pub active_external_count: u64,
    pub inactive_external_count: u64,
    pub purgeable_pageable_count: u64,
    pub purgeable_wired_count: u64,
    pub background_internal_count: u64,
    pub background_external_count: u64,
    pub donated_count: u64,
    pub realtime_count: u64,
    pub max_mem_count: u64,
    pub phantom_ghosts_found: u64,
    pub phantom_ghosts_added: u64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct ProcessorCpuLoadInfo {
    pub cpu_ticks: [u32; CPU_STATE_MAX],
}

/// rusage_info_v6 from sys/resource.h. It starts with ri_uuid[16]; only the first fields are named.
/// sizeof is 464 (clang offsetof: user@16, system@24, resident@64). `rest` must pad the struct to 464 bytes,
/// or proc_pid_rusage writes past it and corrupts the stack.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct RusageInfoV6 {
    pub ri_uuid: [u8; 16],
    pub ri_user_time: u64,
    pub ri_system_time: u64,
    pub ri_pkg_idle_wkups: u64,
    pub ri_interrupt_wkups: u64,
    pub ri_pageins: u64,
    pub ri_wired_size: u64,
    pub ri_resident_size: u64,
    pub ri_phys_footprint: u64,
    pub rest: [u64; 48],
}

const _: () = assert!(std::mem::size_of::<RusageInfoV6>() == 464);

extern "C" {
    pub fn mach_task_self() -> MachPort;
    /// host_statistics64 / host_processor_info need the host port, not the task port (that gives KERN_INVALID_ARGUMENT).
    pub fn mach_host_self() -> MachPort;
    pub fn host_statistics64(
        host: MachPort,
        flavor: HostFlavor,
        host_info: *mut c_void,
        count: *mut MachMsgTypeNumber,
    ) -> KernReturn;
    pub fn host_processor_info(
        host: MachPort,
        flavor: Natural,
        cpu_count: *mut Natural,
        info: *mut *mut u32, // processor_info_array_t = Natural*
        info_count: *mut MachMsgTypeNumber,
    ) -> KernReturn;
    pub fn vm_deallocate(
        target_task: MachPort,
        address: u64,
        size: u64,
    ) -> KernReturn;
    pub fn sysctlbyname(
        name: *const c_char,
        oldp: *mut c_void,
        oldlenp: *mut size_t,
        newp: *const c_void,
        newlen: size_t,
    ) -> c_int;
    pub fn proc_pid_rusage(
        pid: i32,
        flavor: c_int,
        buf: *mut c_void,
        buf_size: *mut u64,
    ) -> c_int;
}

impl HostCpuLoadInfo {
    /// Returns (busy_ticks, total_ticks).
    pub fn delta(&self, prev: &HostCpuLoadInfo) -> (u64, u64) {
        let mut busy = 0u64;
        let mut total = 0u64;
        for i in 0..CPU_STATE_MAX {
            let d = self.cpu_ticks[i].wrapping_sub(prev.cpu_ticks[i]) as u64;
            total += d;
            if i != CPU_STATE_IDLE {
                busy += d;
            }
        }
        (busy, total)
    }
}

impl ProcessorCpuLoadInfo {
    pub fn util(&self, prev: &ProcessorCpuLoadInfo) -> f64 {
        let mut busy = 0u64;
        let mut total = 0u64;
        for i in 0..CPU_STATE_MAX {
            let d = self.cpu_ticks[i].wrapping_sub(prev.cpu_ticks[i]) as u64;
            total += d;
            if i != CPU_STATE_IDLE {
                busy += d;
            }
        }
        if total == 0 {
            0.0
        } else {
            busy as f64 / total as f64
        }
    }
}

pub fn sysctl_str(name: &str) -> Option<String> {
    let c = std::ffi::CString::new(name).ok()?;
    let mut len: size_t = 0;
    unsafe {
        if sysctlbyname(c.as_ptr(), std::ptr::null_mut(), &mut len, std::ptr::null(), 0) != 0 {
            return None;
        }
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u8; len];
        if sysctlbyname(c.as_ptr(), buf.as_mut_ptr() as *mut c_void, &mut len, std::ptr::null(), 0) != 0
        {
            return None;
        }
        buf.truncate(len);
        // The kernel's string ends with a NUL.
        while buf.last() == Some(&0) {
            buf.pop();
        }
        String::from_utf8(buf).ok()
    }
}

pub fn sysctl_u64(name: &str) -> Option<u64> {
    let c = std::ffi::CString::new(name).ok()?;
    let mut val: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    let rc = unsafe {
        sysctlbyname(
            c.as_ptr(),
            &mut val as *mut u64 as *mut c_void,
            &mut len,
            std::ptr::null(),
            0,
        )
    };
    if rc == 0 {
        Some(val)
    } else {
        None
    }
}

/// vm.swapusage → (total_bytes, used_bytes)
pub fn swap_usage() -> Option<(u64, u64)> {
    let c = std::ffi::CString::new("vm.swapusage").ok()?;
    // struct xsw_usage { u64 total; u64 used; u64 avail; … }, in bytes on 64-bit macOS.
    let mut buf = [0u64; 3];
    let mut len = std::mem::size_of_val(&buf);
    let rc = unsafe {
        sysctlbyname(
            c.as_ptr(),
            buf.as_mut_ptr() as *mut c_void,
            &mut len,
            std::ptr::null(),
            0,
        )
    };
    if rc == 0 {
        Some((buf[0], buf[1]))
    } else {
        None
    }
}

/// Page size in bytes (16384 on Apple Silicon).
pub fn page_size() -> u64 {
    sysctl_u64("hw.pagesize").unwrap_or(16384)
}