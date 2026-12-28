//! 自监控：proc_pid_rusage（RUSAGE_INFO_V6）→ vitalsd 自身 CPU% / RSS。
//! DESIGN §9："M1 起就带占用自监控卡"——落位 About 诊断卡（IMPLEMENTATION_PUZZLE P9）。

use crate::ffi::mach::*;
use crate::types::SelfMetrics;

pub struct SelfMon {
    prev_cpu_ns: u64,
    prev_time: Option<std::time::Instant>,
}

impl SelfMon {
    pub fn new() -> Self {
        Self { prev_cpu_ns: 0, prev_time: None }
    }

    pub fn sample(&mut self, dt: f64) -> SelfMetrics {
        let mut ru: RusageInfoV6 = unsafe { std::mem::zeroed() };
        let mut size = std::mem::size_of::<RusageInfoV6>() as u64;
        let pid = unsafe { libc::getpid() };
        let rc = unsafe { proc_pid_rusage(pid, 6 /*RUSAGE_INFO_V6*/, &mut ru as *mut RusageInfoV6 as *mut libc::c_void, &mut size) };
        let rss_mb = if rc == 0 { ru.ri_resident_size as f64 / 1e6 } else { 0.0 };
        let mut cpu_pct = 0.0;
        if rc == 0 {
            let cpu_ns = ru.ri_user_time + ru.ri_system_time;
            let now = std::time::Instant::now();
            if let Some(prev_t) = self.prev_time {
                let real_dt = now.duration_since(prev_t).as_secs_f64();
                if real_dt > 0.0 && dt > 0.0 {
                    let d_ns = cpu_ns.wrapping_sub(self.prev_cpu_ns) as f64;
                    cpu_pct = (d_ns / 1e9 / real_dt * 100.0).max(0.0);
                }
            }
            self.prev_cpu_ns = cpu_ns;
            self.prev_time = Some(now);
        }
        SelfMetrics { cpu_pct, rss_mb }
    }
}