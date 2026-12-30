//! CPU：host_statistics64 总利用率 + host_processor_info 逐核 + 各核心类型利用率推导。
//!
//! 核心类型的**名字和数量**来自 sysctl `hw.nperflevels` / `hw.perflevelN.name` /
//! `hw.perflevelN.logicalcpu`，不写死 P/E：P+E（M1–M4）、S+P（M5 Pro/Max）、三级都按系统报告的来。
//!
//! 哪个 CPU 序号属于哪一级，读设备树 `IODeviceTree:/cpus/cpuN` 的 `logical-cpu-id` 与
//! `cluster-type`（见 `core_types_from_dt`）。这是内核自己用的拓扑，不需要假设排列顺序。
//! 设备树读不到或对不上 sysctl 的核数时，才回落到"性能最低的一级排在前面"的经验顺序
//! （M3 Max 钉核实测、M5 Max 设备树佐证；`LOWEST_FIRST`）。

use crate::ffi::mach::*;
use crate::types::CoreType;

/// 回落用：perflevel 序号大（性能低）的核心排在 CPU 索引前面
const LOWEST_FIRST: bool = true;

/// 每一级的单字母标签：名字首字母大写；系统没给名字时按惯例 level0=P、level1=E；重复则加级号。
fn level_labels(levels: &[(String, u32)]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (i, (name, count)) in levels.iter().enumerate() {
        let mut label = name.chars().find(|c| c.is_ascii_alphabetic()).map(|c| c.to_ascii_uppercase().to_string())
            .unwrap_or_else(|| match i { 0 => "P".into(), 1 => "E".into(), n => format!("L{}", n) });
        if *count > 0 && levels[..i].iter().zip(&out).any(|((_, c), l)| *c > 0 && *l == label) {
            label = format!("{}{}", label, i);
        }
        out.push(label);
    }
    out
}

/// 由 (perflevel 名, 逻辑核数) 列表（按 level 0..N 顺序）生成按 CPU 索引排列的核心类型表。
/// 不知道真实排列时用：假定每一级连续、性能最低的一级在前。
pub fn build_core_types(levels: &[(String, u32)], ncpu: u32) -> Vec<CoreType> {
    let labels = level_labels(levels);
    let mut out: Vec<CoreType> = Vec::new();
    for (i, (name, count)) in levels.iter().enumerate() {
        if *count == 0 {
            continue;
        }
        out.push(CoreType { label: labels[i].clone(), name: name.clone(), count: *count, level: i as u32 });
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

/// 设备树里的一颗 CPU。`index` = `logical-cpu-id`，与 host_processor_info 的下标、
/// powermetrics 的 "CPU n" 是同一个编号。
#[derive(Clone, Debug, PartialEq)]
pub struct DtCpu {
    pub index: u32,
    /// `cluster-type`：实测 "E" / "P"（M1–M4），M5 Max 上是 "M"（sysctl 叫 Performance）和
    /// "P"（sysctl 叫 Super）——**字母与 sysctl 名字的首字母不是一回事**，不能直接当标签用。
    pub cluster_type: String,
}

/// 已知簇类型字母的性能排名（小 = 快）。只在各级核数相同、无法按数量配对时才用得到。
fn cluster_rank(t: &str) -> Option<u32> {
    match t {
        "P" => Some(0),
        "M" => Some(1),
        "E" => Some(2),
        _ => None,
    }
}

/// 用设备树的逐核簇类型，生成按 CPU 索引排列的核心类型表；任何一处对不上就返回 None，
/// 由调用方回落到 `build_core_types`。
///
/// 簇类型字母 → perflevel 的配对：先按已知字母的性能排名配（P > M > E），并用核数校验；
/// 排名用不上（出现没见过的字母）而各级核数互不相同时，按核数配对。
pub fn core_types_from_dt(levels: &[(String, u32)], cpus: &[DtCpu]) -> Option<Vec<CoreType>> {
    let labels = level_labels(levels);
    let active: Vec<usize> = (0..levels.len()).filter(|&i| levels[i].1 > 0).collect();
    let total: u32 = active.iter().map(|&i| levels[i].1).sum();
    if active.is_empty() || cpus.len() as u32 != total {
        return None;
    }
    let mut cpus: Vec<&DtCpu> = cpus.iter().collect();
    cpus.sort_by_key(|c| c.index);
    // 序号必须正好是 0..n
    if cpus.iter().enumerate().any(|(i, c)| c.index as usize != i) {
        return None;
    }
    let mut counts: std::collections::BTreeMap<&str, u32> = std::collections::BTreeMap::new();
    for c in &cpus {
        *counts.entry(c.cluster_type.as_str()).or_default() += 1;
    }
    if counts.len() != active.len() {
        return None;
    }
    let mut level_of: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    // ① 排名配对 + 核数校验
    let mut ranked: Vec<(&str, u32)> = counts.iter().map(|(t, n)| (*t, *n)).collect();
    if ranked.iter().all(|(t, _)| cluster_rank(t).is_some()) {
        ranked.sort_by_key(|(t, _)| cluster_rank(t));
        if ranked.iter().zip(&active).all(|((_, n), &lv)| *n == levels[lv].1) {
            for ((t, _), &lv) in ranked.iter().zip(&active) {
                level_of.insert(t, lv);
            }
        }
    }
    // ② 按核数配对（各级核数互不相同才无歧义）
    if level_of.is_empty() {
        let mut lv_counts: Vec<u32> = active.iter().map(|&i| levels[i].1).collect();
        lv_counts.sort_unstable();
        lv_counts.dedup();
        if lv_counts.len() != active.len() {
            return None;
        }
        for (t, n) in &counts {
            let lv = active.iter().copied().find(|&i| levels[i].1 == *n)?;
            level_of.insert(t, lv);
        }
    }
    // 按 CPU 序号切成连续段。已知机型每一级只有一段；万一某一级不连续，就出多段同标签的项。
    let mut out: Vec<CoreType> = Vec::new();
    for c in &cpus {
        let lv = *level_of.get(c.cluster_type.as_str())?;
        match out.last_mut() {
            Some(last) if last.level == lv as u32 => last.count += 1,
            _ => out.push(CoreType { label: labels[lv].clone(), name: levels[lv].0.clone(), count: 1, level: lv as u32 }),
        }
    }
    Some(out)
}

/// 读设备树 `/cpus` 下的全部 CPU 节点。读不到（非 Apple Silicon / 属性改名）→ 空。
pub fn dt_cpus() -> Vec<DtCpu> {
    use crate::ffi::iokit::*;
    let root = io_entry_from_path("IODeviceTree:/cpus");
    if root == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for child in io_entry_children(root, "IODeviceTree") {
        let is_cpu = io_entry_string(child, "device_type").as_deref() == Some("cpu");
        let index = io_entry_u64(child, "logical-cpu-id").or_else(|| io_entry_u64(child, "cpu-id"));
        let cluster_type = io_entry_string(child, "cluster-type");
        if let (true, Some(index), Some(cluster_type)) = (is_cpu, index, cluster_type) {
            out.push(DtCpu { index: index as u32, cluster_type });
        }
        unsafe { IOObjectRelease(child) };
    }
    unsafe { IOObjectRelease(root) };
    out.sort_by_key(|c| c.index);
    out
}

fn perf_levels() -> Vec<(String, u32)> {
    let n = sysctl_u64("hw.nperflevels").unwrap_or(0);
    (0..n)
        .map(|i| {
            let name = sysctl_str(&format!("hw.perflevel{}.name", i)).unwrap_or_default();
            let count = sysctl_u64(&format!("hw.perflevel{}.logicalcpu", i))
                .or_else(|| sysctl_u64(&format!("hw.perflevel{}.physicalcpu", i)))
                .unwrap_or(0) as u32;
            (name, count)
        })
        .collect()
}

/// 核心拓扑从哪来（诊断卡 / --probe 显示）
pub const TOPOLOGY_DT: &str = "device tree";
pub const TOPOLOGY_ASSUMED: &str = "assumed order";

/// 本机核心类型（按 CPU 索引顺序）+ 排列顺序的来源
pub fn topology() -> (Vec<CoreType>, &'static str) {
    let ncpu = sysctl_u64("hw.logicalcpu").or_else(|| sysctl_u64("hw.ncpu")).unwrap_or(0) as u32;
    let levels = perf_levels();
    match core_types_from_dt(&levels, &dt_cpus()) {
        Some(types) if types.iter().map(|t| t.count).sum::<u32>() == ncpu || ncpu == 0 => (types, TOPOLOGY_DT),
        _ => (build_core_types(&levels, ncpu), TOPOLOGY_ASSUMED),
    }
}

/// 读本机核心类型（按 CPU 索引顺序）
pub fn core_types() -> Vec<CoreType> {
    topology().0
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

/// 某一级全部核心的平均利用率（同一级分成多段时按核数加权）
pub fn level_util(types: &[CoreType], per_core: &[f64], level: u32) -> f64 {
    let (mut sum, mut n, mut start) = (0.0, 0usize, 0usize);
    for t in types {
        let end = (start + t.count as usize).min(per_core.len());
        if t.level == level && start < end {
            sum += per_core[start..end].iter().sum::<f64>();
            n += end - start;
        }
        start = end;
    }
    if n == 0 { 0.0 } else { sum / n as f64 }
}

pub struct CpuCollector {
    prev_total: HostCpuLoadInfo,
    prev_per_core: Vec<ProcessorCpuLoadInfo>,
    /// 核心类型（按 CPU 索引顺序）
    pub types: Vec<CoreType>,
    /// 排列顺序的来源：TOPOLOGY_DT / TOPOLOGY_ASSUMED
    pub topology_source: &'static str,
    initialized: bool,
}

impl CpuCollector {
    pub fn new() -> Self {
        let (types, topology_source) = topology();
        Self {
            prev_total: HostCpuLoadInfo::default(),
            prev_per_core: Vec::new(),
            types,
            topology_source,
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
            let mut cpu_count: Natural = 0;
            let mut info: *mut u32 = std::ptr::null_mut();
            let mut info_count: MachMsgTypeNumber = 0;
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
            let (p_res, e_res) = (level_util(&self.types, &per_core, 0), level_util(&self.types, &per_core, 1));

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

    fn dt(spec: &[(&str, u32)]) -> Vec<DtCpu> {
        let mut out = Vec::new();
        for (t, n) in spec {
            for _ in 0..*n {
                out.push(DtCpu { index: out.len() as u32, cluster_type: t.to_string() });
            }
        }
        out
    }
    fn segs(t: &[CoreType]) -> Vec<(String, u32, u32)> {
        t.iter().map(|x| (x.label.clone(), x.count, x.level)).collect()
    }
    fn s3(l: &str, n: u32, lv: u32) -> (String, u32, u32) {
        (l.to_string(), n, lv)
    }

    #[test]
    fn device_tree_topology_m1_through_m4() {
        let pe = |p: u32, e: u32| lv(&[("Performance", p), ("Efficiency", e)]);
        // (P 核数, E 核数)：M1/M2/M3 4+4，M1 Pro/Max 8+2，M1 Ultra 16+4，M2 Pro 8+4，M2 Ultra 16+8，
        // M3 Pro 6+6，M3 Max 12+4，M4 4+6，M4 Pro 10+4，M4 Max 12+4。设备树里 E 簇在前。
        for (p, e) in [(4, 4), (8, 2), (16, 4), (8, 4), (16, 8), (6, 6), (12, 4), (4, 6), (10, 4), (12, 4)] {
            let t = core_types_from_dt(&pe(p, e), &dt(&[("E", e), ("P", p)])).unwrap();
            assert_eq!(segs(&t), vec![s3("E", e, 1), s3("P", p, 0)], "{p}P+{e}E");
        }
        // 顺序来自设备树而不是假设：P 簇排在前面也照实标
        let t = core_types_from_dt(&pe(8, 4), &dt(&[("P", 8), ("E", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 8, 0), s3("E", 4, 1)]);
    }

    #[test]
    fn device_tree_topology_m5_super_cores() {
        // M5 Max 实测（Mac17,14）：sysctl perflevel0 = Super×6、perflevel1 = Performance×12；
        // 设备树 cpu0–11 cluster-type "M"，cpu12–17 "P"。"P" 簇是 Super 核，不是 Performance 核。
        let levels = lv(&[("Super", 6), ("Performance", 12)]);
        let t = core_types_from_dt(&levels, &dt(&[("M", 12), ("P", 6)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 12, 1), s3("S", 6, 0)]);
        // 两级核数相同也要配对正确（靠排名，不靠核数）
        let t = core_types_from_dt(&lv(&[("Super", 6), ("Performance", 6)]), &dt(&[("M", 6), ("P", 6)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 6, 1), s3("S", 6, 0)]);
        // M5 Pro 15 核：5S + 10P
        let t = core_types_from_dt(&lv(&[("Super", 5), ("Performance", 10)]), &dt(&[("M", 10), ("P", 5)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 10, 1), s3("S", 5, 0)]);
        // 基础款 M5（4S + 6E）：E 在前。macOS 26.3.1 之前 perflevel0 还叫 Performance，两种名字都要对
        let t = core_types_from_dt(&lv(&[("Super", 4), ("Efficiency", 6)]), &dt(&[("E", 6), ("P", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 1), s3("S", 4, 0)]);
        let t = core_types_from_dt(&lv(&[("Performance", 4), ("Efficiency", 6)]), &dt(&[("E", 6), ("P", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 1), s3("P", 4, 0)]);
    }

    #[test]
    fn device_tree_topology_m6_three_levels_not_sorted_by_tier() {
        // M6（exelban/stats #3668 贴的 ioreg）：cpu0–5 "E"，cpu6–7 "P"（Super），cpu8–11 "M"（Performance）。
        // 三级，而且序号不按性能排 —— "最低一级在前"的回落顺序在这台上是错的，必须读设备树。
        let levels = lv(&[("Super", 2), ("Performance", 4), ("Efficiency", 6)]);
        let t = core_types_from_dt(&levels, &dt(&[("E", 6), ("P", 2), ("M", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 2), s3("S", 2, 0), s3("P", 4, 1)]);
        let per_core = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9, 0.9, 0.5, 0.5, 0.5, 0.5];
        assert!((level_util(&t, &per_core, 0) - 0.9).abs() < 1e-9);
        assert!((level_util(&t, &per_core, 1) - 0.5).abs() < 1e-9);
        assert!((level_util(&t, &per_core, 2) - 0.1).abs() < 1e-9);
        assert_ne!(segs(&build_core_types(&levels, 12)), segs(&t));
        // iMac 上的 10 核款：2S + 3P + 5E
        let t = core_types_from_dt(&lv(&[("Super", 2), ("Performance", 3), ("Efficiency", 5)]), &dt(&[("E", 5), ("P", 2), ("M", 3)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 5, 2), s3("S", 2, 0), s3("P", 3, 1)]);
    }

    #[test]
    fn device_tree_topology_ultra_efficiency_cores_split_per_die() {
        // M1 Ultra（iSMC m1-ultra 实机数据）：两个 die 各带 2 个 E 核 —— CPU 0–1、10–11 是 E，2–9、12–19 是 P
        let levels = lv(&[("Performance", 16), ("Efficiency", 4)]);
        let t = core_types_from_dt(&levels, &dt(&[("E", 2), ("P", 8), ("E", 2), ("P", 8)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 2, 1), s3("P", 8, 0), s3("E", 2, 1), s3("P", 8, 0)]);
        let mut per_core = vec![1.0; 20];
        for i in [0, 1, 10, 11] {
            per_core[i] = 0.0;
        }
        assert_eq!(level_util(&t, &per_core, 0), 1.0);
        assert_eq!(level_util(&t, &per_core, 1), 0.0);
        // 回落顺序会把 CPU 0–3 当 E 核（错的）——所以诊断里要写明拓扑来源
        assert_eq!(segs(&build_core_types(&levels, 20)), vec![s3("E", 4, 1), s3("P", 16, 0)]);
    }

    #[test]
    fn device_tree_topology_unknown_letters_and_mismatches() {
        let levels = lv(&[("Performance", 8), ("Efficiency", 4)]);
        // 没见过的簇类型字母：核数互不相同 → 按核数配对
        let t = core_types_from_dt(&levels, &dt(&[("X", 4), ("Y", 8)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 4, 1), s3("P", 8, 0)]);
        // 没见过的字母 + 核数相同：无法判断 → None（调用方回落）
        assert_eq!(core_types_from_dt(&lv(&[("Performance", 4), ("Efficiency", 4)]), &dt(&[("X", 4), ("Y", 4)])), None);
        // 簇类型种数 / 总核数 / 各级核数对不上 sysctl → None
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 12)])), None);
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 4), ("P", 6)])), None);
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 6), ("P", 6)])), None);
        assert_eq!(core_types_from_dt(&levels, &[]), None);
        // 序号有洞 → None
        let mut holes = dt(&[("E", 4), ("P", 8)]);
        holes[11].index = 12;
        assert_eq!(core_types_from_dt(&levels, &holes), None);
        // 同一级不连续：按序号分段，标签不乱
        let t = core_types_from_dt(&levels, &dt(&[("E", 2), ("P", 8), ("E", 2)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 2, 1), s3("P", 8, 0), s3("E", 2, 1)]);
        assert!((level_util(&t, &[1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.5], 1) - 0.75).abs() < 1e-9);
    }

    #[test]
    fn this_machine_topology_is_consistent() {
        // 在任何一台 Apple Silicon Mac 上跑都应成立：设备树给得出拓扑，且核数与 sysctl 一致
        let cpus = dt_cpus();
        if cpus.is_empty() {
            return; // 非 Apple Silicon / CI 虚拟机
        }
        let (types, source) = topology();
        let ncpu = sysctl_u64("hw.logicalcpu").unwrap_or(0) as u32;
        assert_eq!(types.iter().map(|t| t.count).sum::<u32>(), ncpu);
        assert_eq!(source, TOPOLOGY_DT, "device tree topology rejected: {:?} vs {:?}", cpus, perf_levels());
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
