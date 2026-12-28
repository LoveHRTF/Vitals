//! CPU：host_statistics64 总利用率 + host_processor_info 逐核 + P/E 集群 residency 推导。
//! P/E 映射：**实测（M3 Max / Mac15,9，2026-12-28 spinner 钉核法）E 核 = index 0..e_count-1，
//! P 核 = index e_count..ncpu-1**——与"P 在前"的惯例相反。其他机型若反转，改 E_FIRST。

use crate::ffi::mach::*;

pub struct CpuCollector {
    prev_total: HostCpuLoadInfo,
    prev_per_core: Vec<ProcessorCpuLoadInfo>,
    pub p_count: u32,
    pub e_count: u32,
    ncpu: u32,
    initialized: bool,
}

impl CpuCollector {
    pub fn new() -> Self {
        let p = sysctl_u64("hw.perflevel0.physicalcpu").unwrap_or(0) as u32;
        let e = sysctl_u64("hw.perflevel1.physicalcpu").unwrap_or(0) as u32;
        let ncpu = sysctl_u64("hw.ncpu").unwrap_or(0) as u32;
        Self {
            prev_total: HostCpuLoadInfo::default(),
            prev_per_core: Vec::new(),
            p_count: p,
            e_count: e,
            ncpu,
            initialized: false,
        }
    }

    /// 返回 (总利用率, 逐核利用率, p_residency, e_residency, ok)
    pub fn sample(&mut self) -> (f64, Vec<f64>, f64, f64, bool) {
        unsafe {
            // ---- 总利用率 ----
            let mut load = HostCpuLoadInfo::default();
            let mut count = (std::mem::size_of::<HostCpuLoadInfo>() / 4) as u32;
            let kr = host_statistics64(
                mach_host_self(),
                HOST_CPU_LOAD_INFO,
                &mut load as *mut HostCpuLoadInfo as *mut libc::c_void,
                &mut count,
            );
            let total_util = if kr == 0 {
                if self.initialized {
                    let (busy, tot) = load.delta(&self.prev_total);
                    if tot > 0 {
                        busy as f64 / tot as f64
                    } else {
                        0.0
                    }
                } else {
                    0.0
                }
            } else {
                0.0
            };

            // ---- 逐核 ----
            let mut cpu_count: natural_t = 0;
            let mut info: *mut u32 = std::ptr::null_mut();
            let mut info_count: mach_msg_type_number_t = 0;
            let kr2 = host_processor_info(
                mach_host_self(),
                PROCESSOR_CPU_LOAD_INFO,
                &mut cpu_count,
                &mut info,
                &mut info_count,
            );
            if std::env::var("VITALS_TRACE").is_ok() {
                eprintln!("[cpu] kr_total={} kr2={} cpu_count={} info={:p} info_count={}", kr, kr2, cpu_count, info, info_count);
            }
            let mut per_core = Vec::new();
            if kr2 == 0 && !info.is_null() {
                let n = cpu_count as usize;
                let stride = std::mem::size_of::<ProcessorCpuLoadInfo>() / 4;
                let mut cur: Vec<ProcessorCpuLoadInfo> = Vec::with_capacity(n);
                for i in 0..n {
                    let base = info.add(i * stride) as *mut ProcessorCpuLoadInfo;
                    cur.push(std::ptr::read(base));
                }
                vm_deallocate(mach_task_self(), info as u64, (n * stride * 4) as u64);

                if self.initialized && self.prev_per_core.len() == n {
                    for i in 0..n {
                        per_core.push(cur[i].util(&self.prev_per_core[i]));
                    }
                } else {
                    for _ in 0..n {
                        per_core.push(0.0);
                    }
                }
                self.prev_per_core = cur;
            }

            self.prev_total = load;
            self.initialized = true;

            // ---- P/E residency（推导，E-first 映射：实测见文件头注释）----
            const E_FIRST: bool = true;
            let n = per_core.len();
            let e = (self.e_count as usize).min(n);
            let (e_res, p_res) = if E_FIRST {
                let e_res = if e > 0 { per_core[..e].iter().sum::<f64>() / e as f64 } else { 0.0 };
                let p_res = if n > e { per_core[e..].iter().sum::<f64>() / (n - e) as f64 } else { 0.0 };
                (e_res, p_res)
            } else {
                let p = (self.p_count as usize).min(n);
                let p_res = if p > 0 { per_core[..p].iter().sum::<f64>() / p as f64 } else { 0.0 };
                let e_res = if n > p { per_core[p..].iter().sum::<f64>() / (n - p) as f64 } else { 0.0 };
                (e_res, p_res)
            };

            (total_util, per_core, p_res, e_res, kr == 0 || kr2 == 0)
        }
    }
}