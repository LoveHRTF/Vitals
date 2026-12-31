//! CPU: total utilisation (host_statistics64), per-core utilisation (host_processor_info), and the
//! per-core-type utilisation derived from them.
//!
//! Core type names and counts come from sysctl `hw.nperflevels` / `hw.perflevelN.name` /
//! `hw.perflevelN.logicalcpu`. P/E is not hard-coded: P+E (M1–M4), S+P (M5 Pro/Max) and three levels all work.
//!
//! Which CPU index belongs to which level comes from the device tree: `logical-cpu-id` and `cluster-type`
//! under `IODeviceTree:/cpus/cpuN` (see `core_types_from_dt`). Only when the device tree is unreadable or
//! disagrees with sysctl do we assume "slowest level first" (`LOWEST_FIRST`), as observed on M3 Max and M5 Max.

use crate::ffi::mach::*;
use crate::types::CoreType;

/// Fallback order: higher perflevel numbers (slower cores) take the lower CPU indexes.
const LOWEST_FIRST: bool = true;

/// One-letter label per level: the first letter of the name, upper-cased. Unnamed levels get P (level 0)
/// and E (level 1). A duplicate label gets the level number appended.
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

/// Builds the core type table in CPU index order from (perflevel name, logical core count) pairs listed by level.
/// For when the real layout is unknown: assumes each level is contiguous and the slowest level comes first.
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
        // Topology unreadable or core counts disagree: do not guess, report a single type.
        if ncpu == 0 && !out.is_empty() {
            // ncpu unknown: trust perflevel.
        } else {
            return vec![CoreType { label: "CPU".into(), name: "CPU".into(), count: ncpu, level: 0 }];
        }
    }
    if LOWEST_FIRST {
        out.reverse();
    }
    out
}

/// One CPU in the device tree. `index` is `logical-cpu-id`: the same numbering as host_processor_info
/// indexes and powermetrics "CPU n".
#[derive(Clone, Debug, PartialEq)]
pub struct DtCpu {
    pub index: u32,
    /// `cluster-type`: "E" / "P" on M1–M4. On M5 Max it is "M" (sysctl name Performance) and "P" (sysctl name
    /// Super), so the letter is not the first letter of the sysctl name and cannot be used as the label.
    pub cluster_type: String,
}

/// Performance rank of the known cluster-type letters (lower is faster). Needed only when levels have
/// equal core counts and cannot be matched by count.
fn cluster_rank(t: &str) -> Option<u32> {
    match t {
        "P" => Some(0),
        "M" => Some(1),
        "E" => Some(2),
        _ => None,
    }
}

/// Builds the core type table in CPU index order from the device tree's per-CPU cluster types.
/// Returns None on any mismatch; the caller then falls back to `build_core_types`.
///
/// Cluster letter → perflevel: first by the known rank (P > M > E), verified against core counts.
/// If a letter is unknown and every level has a different core count, by core count.
pub fn core_types_from_dt(levels: &[(String, u32)], cpus: &[DtCpu]) -> Option<Vec<CoreType>> {
    let labels = level_labels(levels);
    let active: Vec<usize> = (0..levels.len()).filter(|&i| levels[i].1 > 0).collect();
    let total: u32 = active.iter().map(|&i| levels[i].1).sum();
    if active.is_empty() || cpus.len() as u32 != total {
        return None;
    }
    let mut cpus: Vec<&DtCpu> = cpus.iter().collect();
    cpus.sort_by_key(|c| c.index);
    // Indexes must be exactly 0..n.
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
    // By rank, verified against core counts.
    let mut ranked: Vec<(&str, u32)> = counts.iter().map(|(t, n)| (*t, *n)).collect();
    if ranked.iter().all(|(t, _)| cluster_rank(t).is_some()) {
        ranked.sort_by_key(|(t, _)| cluster_rank(t));
        if ranked.iter().zip(&active).all(|((_, n), &lv)| *n == levels[lv].1) {
            for ((t, _), &lv) in ranked.iter().zip(&active) {
                level_of.insert(t, lv);
            }
        }
    }
    // By core count; unambiguous only when every level has a different count.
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
    // Split into contiguous runs by CPU index. Known models have one run per level; a non-contiguous
    // level yields several entries with the same label.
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

/// All CPU nodes under `/cpus` in the device tree. Empty when unreadable (not Apple Silicon, or a renamed property).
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

/// Where the core topology came from; shown in the diagnostics.
pub const TOPOLOGY_DT: &str = "device tree";
pub const TOPOLOGY_ASSUMED: &str = "assumed order";

/// This machine's core types in CPU index order, and where that order came from.
pub fn topology() -> (Vec<CoreType>, &'static str) {
    let ncpu = sysctl_u64("hw.logicalcpu").or_else(|| sysctl_u64("hw.ncpu")).unwrap_or(0) as u32;
    let levels = perf_levels();
    match core_types_from_dt(&levels, &dt_cpus()) {
        Some(types) if types.iter().map(|t| t.count).sum::<u32>() == ncpu || ncpu == 0 => (types, TOPOLOGY_DT),
        _ => (build_core_types(&levels, ncpu), TOPOLOGY_ASSUMED),
    }
}

pub fn core_types() -> Vec<CoreType> {
    topology().0
}

/// Mean utilisation per core type, in the same order as `types`.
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

/// Mean utilisation over all cores of one level, weighted by core count when the level is split into several runs.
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
    /// In CPU index order.
    pub types: Vec<CoreType>,
    /// TOPOLOGY_DT or TOPOLOGY_ASSUMED.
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

    /// Returns (total utilisation, per-core utilisation, perflevel0 mean, perflevel1 mean, ok).
    pub fn sample(&mut self) -> (f64, Vec<f64>, f64, f64, bool) {
        unsafe {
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

            // p_res is the perflevel0 level, e_res the perflevel1 level.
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
        // M3 Max: perflevel0 = Performance×12, perflevel1 = Efficiency×4; E comes first by index.
        let t = build_core_types(&lv(&[("Performance", 12), ("Efficiency", 4)]), 16);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 12)]);
        assert_eq!(t[1].level, 0);
    }

    #[test]
    fn s_plus_p_machine_is_not_mislabelled_as_p_e() {
        // No E cores: perflevel0 = Super, perflevel1 = Performance → labels S / P, not P / E.
        let t = build_core_types(&lv(&[("Super", 6), ("Performance", 12)]), 18);
        assert_eq!(labels(&t), vec![("P".into(), 12), ("S".into(), 6)]);
        assert_eq!(t.iter().find(|x| x.label == "S").unwrap().level, 0);
    }

    #[test]
    fn three_levels_and_fallbacks() {
        let t = build_core_types(&lv(&[("Super", 2), ("Performance", 8), ("Efficiency", 4)]), 14);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 8), ("S".into(), 2)]);
        // Unnamed levels: P / E by convention.
        let t = build_core_types(&lv(&[("", 8), ("", 4)]), 12);
        assert_eq!(labels(&t), vec![("E".into(), 4), ("P".into(), 8)]);
        // Core count mismatch, or no perflevels: a single type, no guessing.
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
        // (P, E) counts: M1/M2/M3 4+4, M1 Pro/Max 8+2, M1 Ultra 16+4, M2 Pro 8+4, M2 Ultra 16+8,
        // M3 Pro 6+6, M3 Max 12+4, M4 4+6, M4 Pro 10+4, M4 Max 12+4. The E cluster comes first in the device tree.
        for (p, e) in [(4, 4), (8, 2), (16, 4), (8, 4), (16, 8), (6, 6), (12, 4), (4, 6), (10, 4), (12, 4)] {
            let t = core_types_from_dt(&pe(p, e), &dt(&[("E", e), ("P", p)])).unwrap();
            assert_eq!(segs(&t), vec![s3("E", e, 1), s3("P", p, 0)], "{p}P+{e}E");
        }
        // The order comes from the device tree, not from an assumption: a leading P cluster is reported as such.
        let t = core_types_from_dt(&pe(8, 4), &dt(&[("P", 8), ("E", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 8, 0), s3("E", 4, 1)]);
    }

    #[test]
    fn device_tree_topology_m5_super_cores() {
        // M5 Max (Mac17,14), observed: sysctl perflevel0 = Super×6, perflevel1 = Performance×12;
        // device tree cpu0–11 cluster-type "M", cpu12–17 "P". The "P" cluster is the Super cores.
        let levels = lv(&[("Super", 6), ("Performance", 12)]);
        let t = core_types_from_dt(&levels, &dt(&[("M", 12), ("P", 6)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 12, 1), s3("S", 6, 0)]);
        // Equal counts on both levels must still match (by rank, not by count).
        let t = core_types_from_dt(&lv(&[("Super", 6), ("Performance", 6)]), &dt(&[("M", 6), ("P", 6)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 6, 1), s3("S", 6, 0)]);
        // M5 Pro, 15 cores: 5S + 10P.
        let t = core_types_from_dt(&lv(&[("Super", 5), ("Performance", 10)]), &dt(&[("M", 10), ("P", 5)])).unwrap();
        assert_eq!(segs(&t), vec![s3("P", 10, 1), s3("S", 5, 0)]);
        // Base M5 (4S + 6E): E first. Before macOS 26.3.1 perflevel0 was still named Performance; both names must work.
        let t = core_types_from_dt(&lv(&[("Super", 4), ("Efficiency", 6)]), &dt(&[("E", 6), ("P", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 1), s3("S", 4, 0)]);
        let t = core_types_from_dt(&lv(&[("Performance", 4), ("Efficiency", 6)]), &dt(&[("E", 6), ("P", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 1), s3("P", 4, 0)]);
    }

    #[test]
    fn device_tree_topology_m6_three_levels_not_sorted_by_tier() {
        // M6 (ioreg posted in exelban/stats #3668): cpu0–5 "E", cpu6–7 "P" (Super), cpu8–11 "M" (Performance).
        // Three levels, and the indexes are not ordered by performance: the "slowest level first" fallback is wrong here.
        let levels = lv(&[("Super", 2), ("Performance", 4), ("Efficiency", 6)]);
        let t = core_types_from_dt(&levels, &dt(&[("E", 6), ("P", 2), ("M", 4)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 6, 2), s3("S", 2, 0), s3("P", 4, 1)]);
        let per_core = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9, 0.9, 0.5, 0.5, 0.5, 0.5];
        assert!((level_util(&t, &per_core, 0) - 0.9).abs() < 1e-9);
        assert!((level_util(&t, &per_core, 1) - 0.5).abs() < 1e-9);
        assert!((level_util(&t, &per_core, 2) - 0.1).abs() < 1e-9);
        assert_ne!(segs(&build_core_types(&levels, 12)), segs(&t));
        // The 10-core iMac variant: 2S + 3P + 5E.
        let t = core_types_from_dt(&lv(&[("Super", 2), ("Performance", 3), ("Efficiency", 5)]), &dt(&[("E", 5), ("P", 2), ("M", 3)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 5, 2), s3("S", 2, 0), s3("P", 3, 1)]);
    }

    #[test]
    fn device_tree_topology_ultra_efficiency_cores_split_per_die() {
        // M1 Ultra (hardware data from iSMC m1-ultra): each die has 2 E cores. CPUs 0–1 and 10–11 are E; 2–9 and 12–19 are P.
        let levels = lv(&[("Performance", 16), ("Efficiency", 4)]);
        let t = core_types_from_dt(&levels, &dt(&[("E", 2), ("P", 8), ("E", 2), ("P", 8)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 2, 1), s3("P", 8, 0), s3("E", 2, 1), s3("P", 8, 0)]);
        let mut per_core = vec![1.0; 20];
        for i in [0, 1, 10, 11] {
            per_core[i] = 0.0;
        }
        assert_eq!(level_util(&t, &per_core, 0), 1.0);
        assert_eq!(level_util(&t, &per_core, 1), 0.0);
        // The fallback order takes CPUs 0–3 as the E cores (wrong), which is why the diagnostics state the topology source.
        assert_eq!(segs(&build_core_types(&levels, 20)), vec![s3("E", 4, 1), s3("P", 16, 0)]);
    }

    #[test]
    fn device_tree_topology_unknown_letters_and_mismatches() {
        let levels = lv(&[("Performance", 8), ("Efficiency", 4)]);
        // Unknown cluster letters with different counts: matched by count.
        let t = core_types_from_dt(&levels, &dt(&[("X", 4), ("Y", 8)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 4, 1), s3("P", 8, 0)]);
        // Unknown letters with equal counts: undecidable → None (the caller falls back).
        assert_eq!(core_types_from_dt(&lv(&[("Performance", 4), ("Efficiency", 4)]), &dt(&[("X", 4), ("Y", 4)])), None);
        // Number of cluster types, total cores or per-level counts disagree with sysctl → None.
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 12)])), None);
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 4), ("P", 6)])), None);
        assert_eq!(core_types_from_dt(&levels, &dt(&[("E", 6), ("P", 6)])), None);
        assert_eq!(core_types_from_dt(&levels, &[]), None);
        // A gap in the indexes → None.
        let mut holes = dt(&[("E", 4), ("P", 8)]);
        holes[11].index = 12;
        assert_eq!(core_types_from_dt(&levels, &holes), None);
        // A non-contiguous level: split by index, labels stay correct.
        let t = core_types_from_dt(&levels, &dt(&[("E", 2), ("P", 8), ("E", 2)])).unwrap();
        assert_eq!(segs(&t), vec![s3("E", 2, 1), s3("P", 8, 0), s3("E", 2, 1)]);
        assert!((level_util(&t, &[1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.5], 1) - 0.75).abs() < 1e-9);
    }

    #[test]
    fn this_machine_topology_is_consistent() {
        // Must hold on any Apple Silicon Mac: the device tree yields a topology whose core count matches sysctl.
        let cpus = dt_cpus();
        if cpus.is_empty() {
            return; // not Apple Silicon, or a CI VM
        }
        let (types, source) = topology();
        let ncpu = sysctl_u64("hw.logicalcpu").unwrap_or(0) as u32;
        assert_eq!(types.iter().map(|t| t.count).sum::<u32>(), ncpu);
        assert_eq!(source, TOPOLOGY_DT, "device tree topology rejected: {:?} vs {:?}", cpus, perf_levels());
    }

    #[test]
    fn per_type_utilisation() {
        let t = build_core_types(&lv(&[("Super", 2), ("Performance", 2)]), 4);
        // Index order: P, P, S, S.
        let u = type_utils(&t, &[0.2, 0.4, 0.8, 1.0]);
        assert!((u[0] - 0.3).abs() < 1e-9 && (u[1] - 0.9).abs() < 1e-9);
        // A per_core shorter than the topology must not panic.
        assert_eq!(type_utils(&t, &[0.5]), vec![0.5, 0.0]);
    }
}
