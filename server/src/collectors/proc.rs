//! Top-process table, plus the process and thread totals.
//! proc_listpids enumerates the pids; proc_pid_rusage (v6) gives per-process CPU, memory and disk I/O;
//! proc_name gives the name. A full pid scan every second is noticeable on a machine with hundreds of
//! processes, so it runs every 2 s and keeps only the top N.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::ffi::mach::{proc_pid_rusage, RusageInfoV6};
use crate::types::ProcessInfo;

const PROC_ALL_PIDS: u32 = 1;
const RESCAN: Duration = Duration::from_secs(2);
const TOP_N: usize = 12;

extern "C" {
    fn proc_listpids(_type: u32, typeinfo: u32, buffer: *mut c_void, buffersize: i32) -> i32;
    fn proc_name(pid: i32, buffer: *mut c_char, buffersize: u32) -> i32;
}
use libc::{c_char, c_void};

/// The cumulative counters of one pid at the previous scan.
struct Prev {
    cpu_ns: u64,
    disk_r: u64,
    disk_w: u64,
    t: Instant,
}

// WebKit services are launched by launchd. A parent PID comparison would miss
// them. Resolve the macOS attribution API optionally and never count unrelated
// WebKit processes if it is unavailable.
type ResponsiblePid = unsafe extern "C" fn(i32) -> i32;

fn responsible_pid() -> Option<ResponsiblePid> {
    static LOOKUP: std::sync::OnceLock<Option<ResponsiblePid>> = std::sync::OnceLock::new();
    *LOOKUP.get_or_init(|| unsafe {
        let symbol = libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr());
        if symbol.is_null() { None } else { Some(std::mem::transmute::<*mut c_void, ResponsiblePid>(symbol)) }
    })
}

pub struct ProcCollector {
    prev: HashMap<i32, Prev>,
    last_scan: Option<Instant>,
    cached: Vec<ProcessInfo>,
    pub webkit_mb: Option<f64>,
    proc_count: u32,
    thread_count: u32,
}

impl ProcCollector {
    pub fn new() -> Self {
        Self { prev: HashMap::new(), last_scan: None, cached: Vec::new(), webkit_mb: None, proc_count: 0, thread_count: 0 }
    }

    pub fn counts(&self) -> (u32, u32) {
        (self.proc_count, self.thread_count)
    }

    /// Called every tick. Rescans at most every 2 s; otherwise returns the cached table.
    pub fn sample(&mut self) -> (Vec<ProcessInfo>, u32, u32) {
        let need = match self.last_scan {
            None => true,
            Some(t) => t.elapsed() >= RESCAN,
        };
        if need {
            self.rescan();
            self.last_scan = Some(Instant::now());
        }
        (self.cached.clone(), self.proc_count, self.thread_count)
    }

    fn rescan(&mut self) {
        // Start with room for 4096 pids; grow when that is not enough.
        let cap = 4096usize;
        let mut buf: Vec<u32> = vec![0; cap];
        let mut n = unsafe { proc_listpids(PROC_ALL_PIDS, 0, buf.as_mut_ptr() as *mut c_void, (cap * 4) as i32) };
        if n <= 0 {
            return;
        }
        let count = (n as usize) / 4;
        if count > cap {
            buf = vec![0; count + 16];
            n = unsafe { proc_listpids(PROC_ALL_PIDS, 0, buf.as_mut_ptr() as *mut c_void, ((count + 16) * 4) as i32) };
            if n <= 0 {
                return;
            }
        }
        let pids: Vec<i32> = buf[..(n as usize) / 4].iter().map(|&p| p as i32).collect();
        self.proc_count = pids.len() as u32;

        let now = Instant::now();
        let mut rows: Vec<ProcessInfo> = Vec::with_capacity(pids.len());
        let mut seen: std::collections::HashSet<i32> = std::collections::HashSet::with_capacity(pids.len());

        let own_pid = std::process::id() as i32;
        let mut webkit_mb = None;
        for &pid in &pids {
            if pid <= 0 {
                continue;
            }
            seen.insert(pid);
            let mut ru: RusageInfoV6 = unsafe { std::mem::zeroed() };
            let mut size = std::mem::size_of::<RusageInfoV6>() as u64;
            let rc = unsafe { proc_pid_rusage(pid, 6, &mut ru as *mut RusageInfoV6 as *mut c_void, &mut size) };
            if rc != 0 {
                continue;
            }
            let cpu_ns = ru.ri_user_time.wrapping_add(ru.ri_system_time);
            // ri_diskio_bytesread is rest[14], ri_diskio_byteswritten is rest[15] (rusage_info_v6 layout; see ffi/mach.rs).
            let disk_r = ru.rest[14];
            let disk_w = ru.rest[15];
            let mem_mb = ru.ri_phys_footprint as f64 / 1e6;

            let (cpu_pct, d_r_mbs, d_w_mbs) = if let Some(p) = self.prev.get(&pid) {
                let dt = now.duration_since(p.t).as_secs_f64();
                let cpu = if dt > 0.0 {
                    (cpu_ns.wrapping_sub(p.cpu_ns) as f64 / 1e9 / dt * 100.0).max(0.0)
                } else {
                    0.0
                };
                let dr = if dt > 0.0 { disk_r.wrapping_sub(p.disk_r) as f64 / dt / 1e6 } else { 0.0 };
                let dw = if dt > 0.0 { disk_w.wrapping_sub(p.disk_w) as f64 / dt / 1e6 } else { 0.0 };
                (cpu, dr, dw)
            } else {
                (0.0, 0.0, 0.0)
            };
            self.prev.insert(pid, Prev { cpu_ns, disk_r, disk_w, t: now });

            let mut name_buf = [0u8; 64];
            let nl = unsafe { proc_name(pid, name_buf.as_mut_ptr() as *mut c_char, 64) };
            let name = if nl > 0 {
                String::from_utf8_lossy(&name_buf[..nl as usize]).into_owned()
            } else {
                format!("pid-{}", pid)
            };

            if name.starts_with("com.apple.WebKit.") && responsible_pid().is_some_and(|owner| unsafe { owner(pid) } == own_pid) {
                *webkit_mb.get_or_insert(0.0) += mem_mb;
            }
            rows.push(ProcessInfo { pid, name, cpu_pct, mem_mb, disk_read_mbs: d_r_mbs.max(0.0), disk_write_mbs: d_w_mbs.max(0.0) });
        }

        self.prev.retain(|pid, _| seen.contains(pid));

        self.thread_count = crate::ffi::mach::sysctl_u64("kern.num_threads").unwrap_or(0) as u32;

        rows.sort_by(|a, b| b.cpu_pct.partial_cmp(&a.cpu_pct).unwrap_or(std::cmp::Ordering::Equal));
        rows.truncate(TOP_N);
        rows.shrink_to_fit();
        self.cached = rows;
        self.webkit_mb = webkit_mb;
    }
}