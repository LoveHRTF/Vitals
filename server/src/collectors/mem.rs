//! Memory: vm_statistics64, the memory-pressure dispatch source and vm.swapusage.
//! "Used" approximates Activity Monitor: anonymous (internal) + wired + compressor pages.
//! Pressure comes from the dispatch source (normal / warn / critical), with a heuristic until the first event.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::ffi::dispatch::{MemoryPressureSource, LEVEL_CRITICAL, LEVEL_WARN};
use crate::ffi::mach::*;

/// Memory is counted in GiB (2^30), to match the "64 GB" in "About This Mac" (hw.memsize = 64 GiB = 68.72e9 B).
const GIB: f64 = 1073741824.0;
use crate::types::MemMetrics;

pub struct MemCollector {
    memsize: u64,
    page: u64,
    level: Arc<AtomicU64>,
    #[allow(dead_code)]
    mp_source: Option<MemoryPressureSource>,
    saw_event: bool,
    prev_pageins: u64,
    prev_pageouts: u64,
}

impl MemCollector {
    pub fn new() -> Self {
        let memsize = sysctl_u64("hw.memsize").unwrap_or(0);
        let page = page_size();
        let level = Arc::new(AtomicU64::new(0));
        let mp_source = MemoryPressureSource::new(level.clone());
        Self { memsize, page, level, mp_source, saw_event: false, prev_pageins: 0, prev_pageouts: 0 }
    }

    pub fn sample(&mut self, dt: f64) -> MemMetrics {
        unsafe {
            let mut vm = std::mem::MaybeUninit::<VmStatistics64>::uninit();
            let mut count = (std::mem::size_of::<VmStatistics64>() / 4) as u32;
            let kr = host_statistics64(
                mach_host_self(),
                HOST_VM_INFO64,
                vm.as_mut_ptr() as *mut libc::c_void,
                &mut count,
            );
            if std::env::var("VITALS_TRACE").is_ok() {
                eprintln!("[mem] kr={} count={} sizeof={}", kr, count, std::mem::size_of::<VmStatistics64>());
            }
            if kr != 0 {
                return MemMetrics {
                    used_gb: 0.0,
                    total_gb: self.memsize as f64 / GIB,
                    pressure: "normal".into(),
                    swap_gb: 0.0,
                    compressed_gb: 0.0,
                    wired_gb: 0.0,
                    app_gb: 0.0,
                    cache_gb: 0.0,
                    purgeable_gb: 0.0,
                    pagein_ps: 0.0,
                    pageout_ps: 0.0,
                    bw_read_gbs: None,
                    bw_write_gbs: None,
                };
            }
            let vm = vm.assume_init();

            if std::env::var("VITALS_TRACE").is_ok() {
                eprintln!(
                    "[mem2] memsize={} page={} internal={} wire={} compressor={} swapin={} swapout={}",
                    self.memsize, self.page, vm.internal_page_count, vm.wire_count,
                    vm.compressor_page_count, vm.swapins, vm.swapouts
                );
            }
            let page = self.page as f64;
            let used_pages =
                vm.internal_page_count as f64 + vm.wire_count as f64 + vm.compressor_page_count as f64;
            let used_gb = used_pages * page / GIB;
            let total_gb = self.memsize as f64 / GIB;
            let compressed_gb = vm.compressor_page_count as f64 * page / GIB;
            let wired_gb = vm.wire_count as f64 * page / GIB;

            let swap_gb = swap_usage().map(|(_, used)| used as f64 / GIB).unwrap_or(0.0);

            // Dispatch events win. Until the first event, a heuristic: compressor above 8% of RAM or swap above 4 GiB → warn.
            let level = self.level.load(Ordering::Relaxed);
            if level != 0 {
                self.saw_event = true;
            }
            let pressure = if level == LEVEL_CRITICAL {
                "critical"
            } else if level == LEVEL_WARN {
                "warn"
            } else if !self.saw_event {
                let comp_ratio = vm.compressor_page_count as f64 / (self.memsize as f64 / page as f64).max(1.0);
                if comp_ratio > 0.08 || swap_gb > 4.0 {
                    "warn"
                } else {
                    "normal"
                }
            } else {
                "normal"
            };

            // Internal pages ≈ "App Memory" in Activity Monitor; external pages are the file cache.
            let app_gb = vm.internal_page_count as f64 * page / GIB;
            let cache_gb = vm.external_page_count as f64 * page / GIB;
            let purgeable_gb = vm.purgeable_count as f64 * page / GIB;

            let (pagein_ps, pageout_ps) = if dt > 0.0 && self.prev_pageins > 0 {
                ((vm.pageins.wrapping_sub(self.prev_pageins)) as f64 / dt, (vm.pageouts.wrapping_sub(self.prev_pageouts)) as f64 / dt)
            } else {
                (0.0, 0.0)
            };
            self.prev_pageins = vm.pageins;
            self.prev_pageouts = vm.pageouts;

            MemMetrics {
                used_gb,
                total_gb,
                pressure: pressure.into(),
                swap_gb,
                compressed_gb,
                wired_gb,
                app_gb,
                cache_gb,
                purgeable_gb,
                pagein_ps,
                pageout_ps,
                // No source for memory bandwidth: powermetrics on macOS 27 has no bandwidth sampler, and the
                // IOReport value API no longer works.
                bw_read_gbs: None,
                bw_write_gbs: None,
            }
        }
    }
}