//! CPU：host_statistics64 总利用率 + host_processor_info 逐核 + 各核心类型利用率推导。
//!
//! 核心类型来自 sysctl `hw.nperflevels` / `hw.perflevelN.name` / `hw.perflevelN.logicalcpu`，
//! 不写死 P/E：P+E（M1–M4）、S+P（无 E 核的机型）、三级都按系统报告的名字来。
//!
//! CPU 索引顺序：**实测（M3 Max / Mac15,9，spinner 钉核法）最低性能级在前**——E 核 = index
//! 0..e-1，P 核在后。这里把它推广为"perflevel 序号从大到小排"（LOWEST_FIRST）。只在 M3 Max 上
//! 验证过；其他机型若相反，改这个常量。

use crate::ffi::mach::*;
use crate::types::CoreType;

/// perflevel 序号大（性能低）的核心排在 CPU 索引前面
const LOWEST_FIRST: bool = true;

/// 由 (perflevel 名, 逻辑核数) 列表（按 level 0..N 顺序）生成按 CPU 索引排列的核心类型表。
pub fn build_core_types(levels: &[(String, u32)], ncpu: u32) -> Vec<CoreType> {
    let mut out: Vec<CoreType> = Vec::new();
    for (i, (name, count)) in levels.iter().enumerate() {
        if *count == 0 {
            continue;
        }
        // 标签 = 名字首字母大写；系统没给名字时按惯例 level0=P、level1=E
        let mut label = name.chars().find(|c| c.is_ascii_alphabetic()).map(|c| c.to_ascii_uppercase().to_string())
            .unwrap_or_else(|| match i { 0 => "P".into(), 1 => "E".into(), n => format!("L{}", n) });
        if out.iter().any(|t| t.label == label) {
            label = format!("{}{}", label, i);
        }
        out.push(CoreType { label, name: name.clone(), count: *count, level: i as u32 });
    }
    let sum: u32 = out.iter().map(|t| t.count).sum();
    if out.is_empty() || sum != ncpu {
        // 拓扑读不到 / 对不上核数：不猜，全部归一类
        if ncpu == 0 && !out.is_empty() {
            // ncpu 未知时信 perflevel
        } else {
            return vec![CoreType { label: "CPU".into(), name: "CPU".into(), count: ncpu, level: 0 }];
        }
    }
    if LOWEST_FIRST {
        out.reverse();
    }
    out
}

/// 读本机核心类型（按 CPU 索引顺序）
pub fn core_types() -> Vec<CoreType> {
    let ncpu = sysctl_u64("hw.logicalcpu").or_else(|| sysctl_u64("hw.ncpu")).unwrap_or(0) as u32;
    let n = sysctl_u64("hw.nperflevels").unwrap_or(0);
    let mut levels = Vec::new();
    for i in 0..n {
        let name = sysctl_str(&format!("hw.perflevel{}.name", i)).unwrap_or_default();
        let count = sysctl_u64(&format!("hw.perflevel{}.logicalcpu", i))
            .or_else(|| sysctl_u64(&format!("hw.perflevel{}.physicalcpu", i)))
            .unwrap_or(0) as u32;
        levels.push((name, count));
    }
    build_core_types(&levels, ncpu)
}

/// 各核心类型的平均利用率，与 types 同序
pub fn type_utils(types: &[CoreType], per_core: &[f64]) -> Vec<f64> {
    let mut out = Vec::with_capacity(types.len());
    let mut start = 0usize;
    for t in types {
        let end = (start + t.count as usize).min(per_core.len());
        let slice = if start < end { &per_core[start..end] } else { &per_core[0..0] };
        out.push(if slice.is_empty() { 0.0 } else { slice.iter().sum::<f64>() / slice.len() as f64 });
        start = end;
    }
    out
}

pub struct CpuCollector {
    prev_total: HostCpuLoadInfo,
    prev_per_core: Vec<ProcessorCpuLoadInfo>,
    /// 核心类型（按 CPU 索引顺序）
    pub types: Vec<CoreType>,
    initialized: bool,
}

impl CpuCollector {
    pub fn new() -> Self {
        Self {
            prev_total: HostCpuLoadInfo::default(),
            prev_per_core: Vec::new(),
            types: core_types(),
            initialized: false,
        }
    }

    /// 返回 (总利用率, 逐核利用率, perflevel0 平均利用率, perflevel1 平均利用率, ok)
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

            // ---- 各类型利用率（推导）：p_res = perflevel0 那一级，e_res = perflevel1 那一级 ----
            let utils = type_utils(&self.types, &per_core);
            let by_level = |lv: u32| self.types.iter().position(|t| t.level == lv).map(|i| utils[i]).unwrap_or(0.0);
            let (p_res, e_res) = (by_level(0), by_level(1));

            (total_util, per_core, p_res, e_res, kr == 0 || kr2 == 0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lv(v: &[(&str, u32)]) -> Vec<(String, u32)> {
        v.iter().map(|(n, c)| (n.to_string(), *c)).collect()
    }
    fn labels(t: &[CoreType]) -> Vec<(String, u32)> {
        t.iter().map(|x| (x.label.clone(), x.count)).collect()
    }

    #[test]
    fn p_plus_e_machine() {
        // M3 Max：perflevel0 = Performance×12，perflevel1 = Efficiency×4；索引顺序 E 在前
        let t = build_core_types(&lv(&[("Performance", 12), ("Efficiency", 4)]), 16);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 12)]);
        assert_eq!(t[1].level, 0);
    }

    #[test]
    fn s_plus_p_machine_is_not_mislabelled_as_p_e() {
        // 无 E 核机型：perflevel0 = Super，perflevel1 = Performance → 标签 S / P，不是 P / E
        let t = build_core_types(&lv(&[("Super", 6), ("Performance", 12)]), 18);
        assert_eq!(labels(&t), vec![("P".into(), 12), ("S".into(), 6)]);
        assert_eq!(t.iter().find(|x| x.label == "S").unwrap().level, 0);
    }

    #[test]
    fn three_levels_and_fallbacks() {
        let t = build_core_types(&lv(&[("Super", 2), ("Performance", 8), ("Efficiency", 4)]), 14);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 8), ("S".into(), 2)]);
        // 没名字：按惯例 P / E
        let t = build_core_types(&lv(&[("", 8), ("", 4)]), 12);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 8)]);
        // 核数对不上 / 无 perflevel：不猜，归一类
        let t = build_core_types(&lv(&[("Performance", 8), ("Efficiency", 4)]), 10);
        assert_eq!(labels(&t), vec![("CPU".into(), 10)]);
        let t = build_core_types(&[], 8);
        assert_eq!(labels(&t), vec![("CPU".into(), 8)]);
    }

    #[test]
    fn per_type_utilisation() {
        let t = build_core_types(&lv(&[("Super", 2), ("Performance", 2)]), 4);
        // 索引顺序 P,P,S,S
        let u = type_utils(&t, &[0.2, 0.4, 0.8, 1.0]);
        assert!((u[0] - 0.3).abs() < 1e-9 && (u[1] - 0.9).abs() < 1e-9);
        // per_core 比拓扑短也不 panic
        assert_eq!(type_utils(&t, &[0.5]), vec![0.5, 0.0]);
    }
}
