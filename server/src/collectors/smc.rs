//! AppleSMC 读取（macOS 27 / Apple Silicon 实测协议）。
//!
//! 客户端 ABI 是 **80 字节 Message**（不是 exelban/stats 的 84 字节 SMCKeyData_t——那个布局在
//! macOS 27 上返回 0xE00002C2）：
//! key@0(LE u32)、version[6]@4、limits[4]@12、info{size@28,type@32,attr@36}、
//! result@40、status@41、command@42、index@44、bytes[32]@48。selector 恒 2。
//! 读一个 key 两步：command=9 GET_KEY_INFO 取 info.size/type → 回填请求 → command=5 READ_BYTES。
//! 枚举：#KEY 取总数，command=8 READ_INDEX（index@44）取第 i 个 key 名。
//!
//! 普通用户态即可 open + 读（不需要 root），所以 vitalsd 进程内直接读：风扇（FNum/F{i}Ac）、
//! 整机板级功率（PSTR）、GPU 温度（Tg* 键）。vitals-helper 复用同一份实现。

use std::collections::HashMap;

use crate::ffi::iokit::*;
use crate::types::FanMetrics;

const SEL: u32 = 2;
const CMD_READ_BYTES: u8 = 5;
const CMD_READ_INDEX: u8 = 8;
const CMD_GET_KEY_INFO: u8 = 9;

fn fourcc(s: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*s)
}

pub fn key_str(k: &[u8; 4]) -> String {
    String::from_utf8_lossy(k).into_owned()
}

/// 一条 AppleSMC 连接。**长期持有复用**：每次读都重新 IOServiceOpen 而不 close 会在十几分钟内
/// 泄漏上千条连接，内核 SMC client 饱和后所有调用 hang（补27c 教训）。Drop 时 close。
pub struct Smc {
    conn: IoConnect,
    /// key → (size, type)；key info 不变，缓存后每次读只需一次 struct call
    info: HashMap<u32, (u32, u32)>,
}

impl Drop for Smc {
    fn drop(&mut self) {
        if self.conn != 0 {
            unsafe { IOServiceClose(self.conn) };
        }
    }
}

impl Smc {
    pub fn open() -> Option<Self> {
        let svcs = io_matching_services("AppleSMC");
        let task = unsafe { mach_task_self() };
        let mut found = None;
        for &svc in &svcs {
            if found.is_none() {
                let mut c: IoConnect = 0;
                if unsafe { IOServiceOpen(svc, task, 0, &mut c) } == 0 && c != 0 {
                    found = Some(c);
                }
            }
            unsafe { IOObjectRelease(svc) };
        }
        found.map(|conn| Self { conn, info: HashMap::new() })
    }

    fn call(&self, req: &[u8; 80]) -> Option<[u8; 80]> {
        self.call_raw(req).ok()
    }

    /// Err(code)：SMC 自己回的结果码（`RESULT_KEY_NOT_FOUND` = key 不存在）；调用本身失败 → Err(0xFF)
    fn call_raw(&self, req: &[u8; 80]) -> Result<[u8; 80], u8> {
        let mut reply = [0u8; 80];
        let mut len = 80usize;
        let kr = unsafe {
            IOConnectCallStructMethod(self.conn, SEL, req.as_ptr().cast(), 80, reply.as_mut_ptr().cast(), &mut len)
        };
        if kr != 0 || len != 80 {
            return Err(0xFF);
        }
        if reply[40] != 0 {
            return Err(reply[40]);
        }
        Ok(reply)
    }

    /// SMC 明确回答"没有这个 key"（区别于读失败 / 连接坏了）。
    pub fn key_absent(&mut self, key: &[u8; 4]) -> bool {
        if self.info.contains_key(&fourcc(key)) {
            return false;
        }
        let mut req = [0u8; 80];
        req[0..4].copy_from_slice(&fourcc(key).to_le_bytes());
        req[42] = CMD_GET_KEY_INFO;
        self.call_raw(&req) == Err(RESULT_KEY_NOT_FOUND)
    }

    fn key_info(&mut self, key: &[u8; 4]) -> Option<(u32, u32)> {
        let k = fourcc(key);
        if let Some(v) = self.info.get(&k) {
            return Some(*v);
        }
        let mut req = [0u8; 80];
        req[0..4].copy_from_slice(&k.to_le_bytes());
        req[42] = CMD_GET_KEY_INFO;
        let reply = self.call(&req)?;
        let size = u32::from_le_bytes([reply[28], reply[29], reply[30], reply[31]]);
        let dtype = u32::from_le_bytes([reply[32], reply[33], reply[34], reply[35]]);
        if size == 0 || size > 32 {
            return None;
        }
        self.info.insert(k, (size, dtype));
        Some((size, dtype))
    }

    /// 读原始字节：返回 (type fourcc, bytes, size)
    pub fn read(&mut self, key: &[u8; 4]) -> Option<(u32, [u8; 32], usize)> {
        let (size, dtype) = self.key_info(key)?;
        let mut req = [0u8; 80];
        req[0..4].copy_from_slice(&fourcc(key).to_le_bytes());
        req[28..32].copy_from_slice(&size.to_le_bytes());
        req[32..36].copy_from_slice(&dtype.to_le_bytes());
        req[42] = CMD_READ_BYTES;
        // READ_BYTES 遍的 reply 不回传 size/type（恒 0），只取 bytes@48
        let reply = self.call(&req)?;
        let mut bytes = [0u8; 32];
        bytes[..size as usize].copy_from_slice(&reply[48..48 + size as usize]);
        Some((dtype, bytes, size as usize))
    }

    /// 读并解码成数值；类型不认识 / key 不存在 → None
    pub fn read_f64(&mut self, key: &[u8; 4]) -> Option<f64> {
        let (dtype, bytes, size) = self.read(key)?;
        decode(dtype, &bytes[..size])
    }

    /// key 总数（#KEY）
    pub fn key_count(&mut self) -> u32 {
        self.read_f64(b"#KEY").map(|v| v as u32).unwrap_or(0)
    }

    /// 第 idx 个 key 的名字
    pub fn key_at(&self, idx: u32) -> Option<[u8; 4]> {
        let mut req = [0u8; 80];
        req[42] = CMD_READ_INDEX;
        req[44..48].copy_from_slice(&idx.to_le_bytes());
        let reply = self.call(&req)?;
        let k = u32::from_le_bytes([reply[0], reply[1], reply[2], reply[3]]);
        Some(k.to_be_bytes())
    }

    /// 枚举全部 key 名（启动时一次；几千次 struct call）
    pub fn all_keys(&mut self) -> Vec<[u8; 4]> {
        let n = self.key_count().min(10_000);
        (0..n).filter_map(|i| self.key_at(i)).collect()
    }
}

/// 按 SMC 类型 fourcc 解码。
pub fn decode(dtype: u32, bytes: &[u8]) -> Option<f64> {
    let t = dtype.to_be_bytes();
    let b = |i: usize| *bytes.get(i).unwrap_or(&0);
    match &t {
        b"flt " if bytes.len() >= 4 => Some(f32::from_le_bytes([b(0), b(1), b(2), b(3)]) as f64),
        b"ui8 " => Some(b(0) as f64),
        b"ui16" => Some(u16::from_be_bytes([b(0), b(1)]) as f64),
        b"ui32" => Some(u32::from_be_bytes([b(0), b(1), b(2), b(3)]) as f64),
        b"sp78" => Some(i16::from_be_bytes([b(0), b(1)]) as f64 / 256.0),
        b"fpe2" | b"fp2e" => Some(u16::from_be_bytes([b(0), b(1)]) as f64 / 4.0),
        _ => None,
    }
}

/// kSMCKeyNotFound
const RESULT_KEY_NOT_FOUND: u8 = 0x84;

/// 整机功率候选键，按顺序取第一个有读数的：PSTR（系统总功率）→ PDTR（DC 输入合计）→ PD0R（DC 输入第 0 路）。
/// PD0R 是给 Mac Studio (M5 Ultra) 准备的：公开 dump 里它的 PSTR / PDTR 恒为 0.0，只有 PD0R 在动
/// （metaspartan/mactop #96）。本机（M5 Max Studio）三个键都有读数，PD0R 与 PDTR 相等。
const POWER_KEYS: [&[u8; 4]; 3] = [b"PSTR", b"PDTR", b"PD0R"];

/// 低于这个值当作"这个键没在报数"：笔记本用电池时 PDTR 读 ~0.0001，Ultra Studio 的 PSTR 读 0.0。
const MIN_BOARD_W: f64 = 0.05;

fn pick_board_power(mut read: impl FnMut(&[u8; 4]) -> Option<f64>) -> Option<f64> {
    POWER_KEYS.iter().find_map(|k| read(k).filter(|w| w.is_finite() && *w > MIN_BOARD_W && *w < 2000.0))
}

/// GPU 温度键：`Tg` 前缀。各代具体键名都不一样（M1 `Tg05/Tg0D…`、M2 `Tg0f/Tg0j`、M4 `Tg0G/Tg1U…`、
/// M5 `Tg0U/Tg1Y…`、M6 `Tg1e/Tg0d…`），同一代里基础款和 Pro/Max 也不同，所以按前缀枚举、不维护键表。
/// M3 Max 上 Stats 另外把 Tf1x/Tf2x 当 GPU，但它们与 CPU 的 Tf0x/Tf4x 同前缀、按名分不开，不收。
fn is_gpu_temp_key(k: &[u8; 4]) -> bool {
    k[0] == b'T' && k[1] == b'g'
}

// Apple Silicon 风道位置键。Ta00 等同前缀键含义不同，不能按前缀推断。
// https://github.com/dkorunic/iSMC/blob/master/smc/sensors.go#L102-L105
fn is_airflow_key(k: &[u8; 4]) -> bool {
    matches!(k, b"TaFL" | b"TaFR" | b"TaRL" | b"TaRR")
}

fn plausible_temp(v: f64) -> bool {
    v.is_finite() && v > 1.0 && v < 130.0
}

#[derive(Default, Debug, Clone)]
pub struct SmcSample {
    /// None = 读不到风扇信息；Some(空) = FNum=0（无风扇机型）；Some(非空) = 真实转速
    pub fans: Option<Vec<FanMetrics>>,
    /// 整机板级功率 W
    pub board_w: Option<f64>,
    /// GPU 温度传感器（键名, °C）
    pub gpu_temps: Vec<(String, f64)>,
    pub airflow_temps: Vec<(String, f64)>,
}

pub struct SmcCollector {
    smc: Option<Smc>,
    pub available: bool,
    pub detail: String,
    pub key_count: usize,
    temp_keys: Vec<[u8; 4]>,
}

impl SmcCollector {
    pub fn new() -> Self {
        let Some(mut smc) = Smc::open() else {
            return Self { smc: None, available: false, detail: "AppleSMC open failed".into(), key_count: 0, temp_keys: Vec::new() };
        };
        let keys = smc.all_keys();
        if keys.is_empty() {
            return Self { smc: None, available: false, detail: "AppleSMC opened but #KEY unreadable".into(), key_count: 0, temp_keys: Vec::new() };
        }
        let temp_keys: Vec<[u8; 4]> = keys.iter().filter(|k| is_gpu_temp_key(k) || is_airflow_key(k)).copied().collect();
        let detail = format!("{} keys, {} GPU/airflow temp keys", keys.len(), temp_keys.len());
        Self { smc: Some(smc), available: true, detail, key_count: keys.len(), temp_keys }
    }

    pub fn sample(&mut self) -> SmcSample {
        let Some(smc) = self.smc.as_mut() else { return SmcSample::default() };
        let mut out = SmcSample::default();
        out.fans = read_fans(smc);
        out.board_w = read_board_power(smc);
        for k in &self.temp_keys {
            if let Some(v) = smc.read_f64(k) {
                if plausible_temp(v) {
                    let group = if is_airflow_key(k) { &mut out.airflow_temps } else { &mut out.gpu_temps };
                    group.push((format!("SMC {}", key_str(k)), v));
                }
            }
        }
        out
    }
}

/// 风扇：FNum 是风扇数的权威键。0 rpm 是真实读数（零转速模式），不过滤。
/// 无风扇机型（MacBook Air、MacBook Neo）上 **FNum 这个键根本不存在**（iSMC 的 M3 Air / M5 Air /
/// Neo dump），所以"SMC 明确说没有 FNum"和"FNum = 0"都算无风扇 → Some(空)；读失败才是 None。
pub fn read_fans(smc: &mut Smc) -> Option<Vec<FanMetrics>> {
    let Some(n) = smc.read_f64(b"FNum") else {
        return if smc.key_absent(b"FNum") { Some(Vec::new()) } else { None };
    };
    let n = n as u32;
    let mut fans = Vec::new();
    for i in 0..n.min(8) {
        let key = [b'F', b'0' + i as u8, b'A', b'c'];
        if let Some(rpm) = smc.read_f64(&key) {
            if rpm.is_finite() && (0.0..20_000.0).contains(&rpm) {
                fans.push(FanMetrics { name: format!("Fan {}", i), rpm: rpm as u32, inferred: false });
            }
        }
    }
    // FNum>0 但一个转速都读不到 → 当作未知，别误报成"无风扇"
    if n > 0 && fans.is_empty() {
        return None;
    }
    Some(fans)
}

pub fn read_board_power(smc: &mut Smc) -> Option<f64> {
    pick_board_power(|k| smc.read_f64(k))
}

/// 诊断输出（`vitalsd --probe-smc` / `vitals-helper --probe`）：换新机型排查时把这段贴回来。
pub fn probe_report() -> String {
    let mut out = String::new();
    let Some(mut smc) = Smc::open() else {
        return "AppleSMC open failed\n".into();
    };
    let keys = smc.all_keys();
    out.push_str(&format!("#KEY = {}\n", keys.len()));
    out.push_str(&format!("FNum = {:?}{}\n", smc.read_f64(b"FNum"), if smc.key_absent(b"FNum") { " (key absent → fanless)" } else { "" }));
    out.push_str(&format!("fans: {:?}\n", read_fans(&mut smc)));
    out.push_str(&format!("board power used = {:?}\n", read_board_power(&mut smc)));
    for k in POWER_KEYS {
        out.push_str(&format!("{} = {:?}\n", key_str(k), smc.read_f64(k)));
    }
    out.push_str("temperature-like keys (T***):\n");
    for k in keys.iter().filter(|k| k[0] == b'T') {
        if let Some((dtype, bytes, size)) = smc.read(k) {
            let v = decode(dtype, &bytes[..size]);
            if let Some(v) = v.filter(|v| plausible_temp(*v)) {
                out.push_str(&format!("  {} [{}] = {:.1}\n", key_str(k), String::from_utf8_lossy(&dtype.to_be_bytes()), v));
            }
        }
    }
    out.push_str("power-like keys (P***, flt, >0):\n");
    for k in keys.iter().filter(|k| k[0] == b'P') {
        if let Some((dtype, bytes, size)) = smc.read(k) {
            if &dtype.to_be_bytes() == b"flt " {
                if let Some(v) = decode(dtype, &bytes[..size]).filter(|v| v.is_finite() && *v > 0.0) {
                    out.push_str(&format!("  {} = {:.2}\n", key_str(k), v));
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_power_falls_through_dead_keys() {
        let pick = |vals: &[(&[u8; 4], f64)]| pick_board_power(|k| vals.iter().find(|(n, _)| *n == k).map(|(_, v)| *v));
        // 常见情况（本机 M5 Max Studio）：PSTR 有读数
        assert_eq!(pick(&[(b"PSTR", 84.3), (b"PDTR", 79.5), (b"PD0R", 79.5)]), Some(84.3));
        // 笔记本用电池：PDTR ≈ 0，PSTR 照常
        assert_eq!(pick(&[(b"PSTR", 11.2), (b"PDTR", 0.0001), (b"PD0R", 0.0)]), Some(11.2));
        // Mac Studio (M5 Ultra) 公开 dump：PSTR = PDTR = 0.0，只有 PD0R 在动
        assert_eq!(pick(&[(b"PSTR", 0.0), (b"PDTR", 0.0), (b"PD0R", 27.4)]), Some(27.4));
        // PSTR 不存在、用电池：不要把 0.0001 W 当整机功率报出去
        assert_eq!(pick(&[(b"PDTR", 0.0001), (b"PD0R", 0.0)]), None);
        assert_eq!(pick(&[]), None);
    }

    #[test]
    fn missing_key_is_told_apart_from_a_failed_read() {
        // 真机上才有 SMC；虚拟机 / CI 跳过
        let Some(mut smc) = Smc::open() else { return };
        if smc.key_count() == 0 {
            return;
        }
        assert!(!smc.key_absent(b"#KEY"));
        assert!(smc.key_absent(b"Zz9q"), "a key that cannot exist must report kSMCKeyNotFound");
        // 风扇结论必须是确定的：有风扇 → 非空；没有 FNum → Some(空)
        let fans = read_fans(&mut smc);
        if smc.key_absent(b"FNum") {
            assert_eq!(fans.map(|f| f.len()), Some(0));
        }
    }

    #[test]
    fn decodes_smc_types() {
        assert_eq!(decode(fourcc(b"flt "), &1356.0f32.to_le_bytes()), Some(1356.0));
        assert_eq!(decode(fourcc(b"ui8 "), &[2]), Some(2.0));
        assert_eq!(decode(fourcc(b"ui32"), &[0, 0, 0x0b, 0xb8]), Some(3000.0));
        assert_eq!(decode(fourcc(b"fpe2"), &[0x15, 0x30]), Some(1356.0));
        assert_eq!(decode(fourcc(b"sp78"), &[0x2d, 0x80]), Some(45.5));
        assert_eq!(decode(fourcc(b"ch8*"), &[1, 2, 3, 4]), None);
    }

    #[test]
    fn airflow_keys_are_distinct_from_die_and_gpu() {
        for k in [b"TaFL", b"TaFR", b"TaRL", b"TaRR"] {
            assert!(is_airflow_key(k));
            assert!(!is_gpu_temp_key(k));
        }
        assert!(!is_airflow_key(b"Ta00"));
        assert!(!is_airflow_key(b"Tg08"));
    }

    #[test]
    fn gpu_key_prefix() {
        assert!(is_gpu_temp_key(b"Tg0G"));
        assert!(!is_gpu_temp_key(b"Tp01"));
        assert!(!is_gpu_temp_key(b"Tf14"));
    }
}

/// IOReport 通道枚举：匹配候选 reporter 服务，建订阅，dump 所有通道名/组，挑 fan/rpm/thermal。
pub unsafe fn probe_ioreport_fan() -> String {
    use crate::ffi::cf::*;
    use crate::ffi::iokit::*;
    let mut report = String::new();
    // AppleSMCSensorDispatcher / AppleSMCPMU：dump 全部 registry 属性找 fan/rpm
    for cls in ["AppleSMCSensorDispatcher", "AppleSMCPMU", "AppleHPM", "AppleHPMARMSPMI"] {
        let svc = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, io_service_matching(cls));
        if svc == 0 {
            report.push_str(&format!("{}: not found\n", cls));
            continue;
        }
        let mut props: CFTypeRef = std::ptr::null_mut();
        let kr = IORegistryEntryCreateCFProperties(svc, &mut props, std::ptr::null_mut(), 0);
        if kr != 0 || props.is_null() {
            report.push_str(&format!("{}: CreateCFProperties kr=0x{:x}\n", cls, kr as u32));
            IOObjectRelease(svc);
            continue;
        }
        // CFDictionary 迭代：取 keys
        let count = CFDictionaryGetCount(props);
        let mut keys: Vec<CFTypeRef> = vec![std::ptr::null_mut(); count as usize];
        CFDictionaryGetKeysAndValues(props, keys.as_mut_ptr(), std::ptr::null_mut());
        let mut fan_keys = Vec::new();
        let mut all_keys = Vec::new();
        for i in 0..count {
            let k = keys[i as usize];
            if k.is_null() { continue; }
            let ks = cf_to_string(k);
            if all_keys.len() < 30 { all_keys.push(ks.clone()); }
            let low = ks.to_lowercase();
            if low.contains("fan") || low.contains("rpm") || low.contains("tach") || low.contains("actuat") {
                // 取值
                let v = CFDictionaryGetValue(props, k);
                let vs = if !v.is_null() { cf_to_string(v) } else { "?".into() };
                fan_keys.push(format!("{}={}", ks, vs));
            }
        }
        report.push_str(&format!("{}: {} props; fan/rpm keys: {:?}; all(sample): {:?}\n", cls, count, fan_keys, all_keys));
        CFRelease(props);
        IOObjectRelease(svc);
    }
    report
}
