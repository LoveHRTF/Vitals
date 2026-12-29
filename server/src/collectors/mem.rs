//! 内存：vm_statistics64 + memory-pressure dispatch source + vm.swapusage。
//! used 口径 = Activity Monitor 近似：anonymous(internal) + wired + compressor occupied。
//! pressure：dispatch source 报 normal/warn/critical；未收到事件前用启发式兜底。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::ffi::dispatch::{MemoryPressureSource, DISPATCH_MEMORYPRESSURE_CRITICAL, DISPATCH_MEMORYPRESSURE_WARN};
use crate::ffi::mach::*;

/// 内存按 GiB（2^30）计，对齐 macOS「关于本机」的 64 GB 约定（hw.memsize=64GiB=68.72e9B）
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

            // pressure：dispatch 事件优先；没事件时启发式（compressor 占用 >8% 或 swap 用了 >50% → warn）
            let mask = self.level.load(Ordering::Relaxed);
            if mask != 0 {
                self.saw_event = true;
            }
            let pressure = if mask & DISPATCH_MEMORYPRESSURE_CRITICAL != 0 {
                "critical"
            } else if mask & DISPATCH_MEMORYPRESSURE_WARN != 0 {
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

            // App/Cached/Purgeable（R2.1 #2 分解条）：内部页≈App Memory（Activity Monitor 口径），
            // external=文件缓存，purgeable=可清除
            let app_gb = vm.internal_page_count as f64 * page / GIB;
            let cache_gb = vm.external_page_count as f64 * page / GIB;
            let purgeable_gb = vm.purgeable_count as f64 * page / GIB;

            // 换页速率（R2.2）：pageins/pageouts 累计值差分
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
                // 内存带宽：macOS 27 powermetrics 无 bandwidth sampler（实测 unrecognized），IOReport 值 API 已死 → None
                bw_read_gbs: None,
                bw_write_gbs: None,
            }
        }
    }
}