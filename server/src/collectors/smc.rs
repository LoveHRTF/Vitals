//! AppleSMC reads (protocol as observed on macOS 27 / Apple Silicon).
//!
//! The client ABI is an 80-byte message (not the 84-byte SMCKeyData_t of exelban/stats: that layout
//! returns 0xE00002C2 on macOS 27):
//! key@0 (LE u32), version[6]@4, limits[4]@12, info{size@28, type@32, attr@36},
//! result@40, status@41, command@42, index@44, bytes[32]@48. The selector is always 2.
//! Reading a key takes two calls: command 9 (GET_KEY_INFO) returns info.size / type, which go back into
//! the request for command 5 (READ_BYTES).
//! Enumeration: #KEY holds the count; command 8 (READ_INDEX, index@44) returns the name of key i.
//!
//! Opening and reading work from user space (no root), so vitalsd reads in-process: fans (FNum / F{i}Ac),
//! board power (PSTR) and GPU temperature (Tg* keys). vitals-helper uses the same code.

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

/// One AppleSMC connection. Keep it and reuse it: an IOServiceOpen per read with no close leaks over a
/// thousand connections within minutes, and once the kernel's SMC client table is full every call hangs.
/// Closed on Drop.
pub struct Smc {
    conn: IoConnect,
    /// key → (size, type). Key info never changes; with the cache each read is one struct call.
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
    /// More than one service can match "AppleSMC" (macmon takes only the one named AppleSMCKeysEndpoint;
    /// Stats takes the first). Try them in enumeration order and keep the first connection that can read
    /// `#KEY`. If none can, return the first one that opened, so the caller reports "#KEY unreadable".
    pub fn open() -> Option<Self> {
        let svcs = io_matching_services("AppleSMC");
        let task = unsafe { mach_task_self() };
        let mut usable: Option<Self> = None;
        let mut first_opened: Option<Self> = None;
        for &svc in &svcs {
            if usable.is_none() {
                let mut c: IoConnect = 0;
                if unsafe { IOServiceOpen(svc, task, 0, &mut c) } == 0 && c != 0 {
                    let mut smc = Self { conn: c, info: HashMap::new() };
                    if smc.key_count() > 0 {
                        usable = Some(smc);
                    } else if first_opened.is_none() {
                        first_opened = Some(smc);
                    }
                    // A connection that cannot read #KEY drops here → IOServiceClose.
                }
            }
            unsafe { IOObjectRelease(svc) };
        }
        usable.or(first_opened)
    }

    fn call(&self, req: &[u8; 80]) -> Option<[u8; 80]> {
        self.call_raw(req).ok()
    }

    /// Err(code): the result code from SMC itself (`RESULT_KEY_NOT_FOUND` = no such key). A failed call → Err(0xFF).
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

    /// SMC answers "no such key", as opposed to a failed read or a broken connection.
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

    /// Reads raw bytes: (type fourcc, bytes, size).
    pub fn read(&mut self, key: &[u8; 4]) -> Option<(u32, [u8; 32], usize)> {
        let (size, dtype) = self.key_info(key)?;
        let mut req = [0u8; 80];
        req[0..4].copy_from_slice(&fourcc(key).to_le_bytes());
        req[28..32].copy_from_slice(&size.to_le_bytes());
        req[32..36].copy_from_slice(&dtype.to_le_bytes());
        req[42] = CMD_READ_BYTES;
        // The READ_BYTES reply does not carry size / type (always 0); only bytes@48 is used.
        let reply = self.call(&req)?;
        let mut bytes = [0u8; 32];
        bytes[..size as usize].copy_from_slice(&reply[48..48 + size as usize]);
        Some((dtype, bytes, size as usize))
    }

    /// Reads and decodes to a number. None for an unknown type or a missing key.
    pub fn read_f64(&mut self, key: &[u8; 4]) -> Option<f64> {
        let (dtype, bytes, size) = self.read(key)?;
        decode(dtype, &bytes[..size])
    }

    pub fn key_count(&mut self) -> u32 {
        self.read_f64(b"#KEY").map(|v| v as u32).unwrap_or(0)
    }

    pub fn key_at(&self, idx: u32) -> Option<[u8; 4]> {
        let mut req = [0u8; 80];
        req[42] = CMD_READ_INDEX;
        req[44..48].copy_from_slice(&idx.to_le_bytes());
        let reply = self.call(&req)?;
        let k = u32::from_le_bytes([reply[0], reply[1], reply[2], reply[3]]);
        Some(k.to_be_bytes())
    }

    /// Enumerates every key name. Thousands of struct calls: do it once at startup.
    pub fn all_keys(&mut self) -> Vec<[u8; 4]> {
        let n = self.key_count().min(10_000);
        (0..n).filter_map(|i| self.key_at(i)).collect()
    }
}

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

/// Candidate board power keys; the first with a reading wins: PSTR (total system power) → PDTR (DC input
/// total) → PD0R (DC input rail 0). PD0R is for Mac Studio (M5 Ultra): in a public dump its PSTR / PDTR
/// are always 0.0 and only PD0R moves (metaspartan/mactop #96). On an M5 Max Studio all three keys
/// have readings, and PD0R equals PDTR.
const POWER_KEYS: [&[u8; 4]; 3] = [b"PSTR", b"PDTR", b"PD0R"];

/// Below this a key counts as not reporting: PDTR reads ~0.0001 on a laptop on battery, and PSTR reads
/// 0.0 on an Ultra Studio.
const MIN_BOARD_W: f64 = 0.05;

fn pick_board_power(mut read: impl FnMut(&[u8; 4]) -> Option<f64>) -> Option<f64> {
    POWER_KEYS.iter().find_map(|k| read(k).filter(|w| w.is_finite() && *w > MIN_BOARD_W && *w < 2000.0))
}

/// GPU temperature keys: the `Tg` prefix. The key names differ in every generation (M1 `Tg05/Tg0D…`,
/// M2 `Tg0f/Tg0j`, M4 `Tg0G/Tg1U…`, M5 `Tg0U/Tg1Y…`, M6 `Tg1e/Tg0d…`) and between base and Pro/Max chips,
/// so match by prefix and keep no key table. On M3 Max, Stats also counts Tf1x/Tf2x as GPU, but they share
/// a prefix with the CPU's Tf0x/Tf4x and cannot be told apart by name, so they are left out.
fn is_gpu_temp_key(k: &[u8; 4]) -> bool {
    k[0] == b'T' && k[1] == b'g'
}

// Apple Silicon airflow position keys. Other keys with the same prefix (Ta00…) mean something else, so
// the prefix alone cannot be used.
// https://github.com/dkorunic/iSMC/blob/master/smc/sensors.go#L102-L105
// TaFL/TaFR/TaRL/TaRR: models with four points (front / rear, left / right) such as Mac Studio. The M1
// generation uses TaLP / TaRF (left / right airflow; Stats values.swift lists both for all Apple Silicon)
// and TaLW / TaRW (left / right airflow wall). The base M4 / M5 add TaLR (left rear).
fn is_airflow_key(k: &[u8; 4]) -> bool {
    matches!(k, b"TaFL" | b"TaFR" | b"TaRL" | b"TaRR" | b"TaLP" | b"TaRF" | b"TaLW" | b"TaRW" | b"TaLR")
}

/// CPU core temperature keys: the `Tp` / `Te` prefix with a digit as the third character. The key names
/// differ in every generation (M1 `Tp09/Tp0T/Tp01…`, M2 `Tp1h/Tp0f…`, M3 `Te05/Tf04…`, M4 `Te05/Tp01…`,
/// M5 `Tp00/Tp0O…`, M6 `Tp0j/Te07…`; see Stats values.swift), and macmon also matches by `Tp` / `Te`.
/// The digit excludes `TpD0…` (power-delivery ICs) on M1. The M3 P cores are in `Tf0x/Tf4x`, which share
/// a prefix with the GPU's `Tf1x/Tf2x`, so they are left out.
/// Used only when HID gives no CPU temperature sensor at all (see `SmcCollector::cpu_temps`).
fn is_cpu_temp_key(k: &[u8; 4]) -> bool {
    k[0] == b'T' && (k[1] == b'p' || k[1] == b'e') && k[2].is_ascii_digit()
}

fn plausible_temp(v: f64) -> bool {
    v.is_finite() && v > 1.0 && v < 130.0
}

#[derive(Default, Debug, Clone)]
pub struct SmcSample {
    /// None: fan information unreadable. Some(empty): FNum = 0 (a fanless model). Some(non-empty): real rpm.
    pub fans: Option<Vec<FanMetrics>>,
    /// Board power, W.
    pub board_w: Option<f64>,
    /// GPU temperature sensors: (key name, °C).
    pub gpu_temps: Vec<(String, f64)>,
    pub airflow_temps: Vec<(String, f64)>,
}

pub struct SmcCollector {
    smc: Option<Smc>,
    pub available: bool,
    pub detail: String,
    pub key_count: usize,
    temp_keys: Vec<[u8; 4]>,
    /// CPU core temperature keys: the fallback for when HID has no CPU sensor; not read otherwise.
    cpu_temp_keys: Vec<[u8; 4]>,
}

impl SmcCollector {
    pub fn new() -> Self {
        let Some(mut smc) = Smc::open() else {
            return Self { smc: None, available: false, detail: "AppleSMC open failed".into(), key_count: 0, temp_keys: Vec::new(), cpu_temp_keys: Vec::new() };
        };
        let keys = smc.all_keys();
        if keys.is_empty() {
            return Self { smc: None, available: false, detail: "AppleSMC opened but #KEY unreadable".into(), key_count: 0, temp_keys: Vec::new(), cpu_temp_keys: Vec::new() };
        }
        let temp_keys: Vec<[u8; 4]> = keys.iter().filter(|k| is_gpu_temp_key(k) || is_airflow_key(k)).copied().collect();
        let cpu_temp_keys: Vec<[u8; 4]> = keys.iter().filter(|k| is_cpu_temp_key(k)).copied().collect();
        let detail = format!("{} keys, {} GPU/airflow temp keys", keys.len(), temp_keys.len());
        Self { smc: Some(smc), available: true, detail, key_count: keys.len(), temp_keys, cpu_temp_keys }
    }

    /// CPU core temperatures (key name, °C) from the `Tp* / Te*` keys. Call it only when HID has no CPU
    /// sensor: otherwise it would add dozens of struct calls to every one-second sample.
    pub fn cpu_temps(&mut self) -> Vec<(String, f64)> {
        let Some(smc) = self.smc.as_mut() else { return Vec::new() };
        self.cpu_temp_keys
            .iter()
            .filter_map(|k| smc.read_f64(k).filter(|v| plausible_temp(*v)).map(|v| (format!("SMC {}", key_str(k)), v)))
            .collect()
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

/// Fans. FNum is the authoritative fan count. 0 rpm is a real reading (zero-rpm mode) and is kept.
/// On fanless models (MacBook Air, MacBook Neo) the FNum key does not exist at all (iSMC dumps of M3 Air,
/// M5 Air and Neo), so both "SMC says there is no FNum" and "FNum = 0" mean fanless → Some(empty).
/// Only a failed read gives None.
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
    // FNum > 0 but no rpm readable: unknown. Do not report it as fanless.
    if n > 0 && fans.is_empty() {
        return None;
    }
    Some(fans)
}

pub fn read_board_power(smc: &mut Smc) -> Option<f64> {
    pick_board_power(|k| smc.read_f64(k))
}

/// Diagnostic output for `vitalsd --probe-smc` / `vitals-helper --probe`.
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
    let cpu_fallback: Vec<String> = keys.iter().filter(|k| is_cpu_temp_key(k)).map(|k| key_str(k)).collect();
    out.push_str(&format!("CPU temp keys used when HID has no CPU sensor ({}): {}\n", cpu_fallback.len(), cpu_fallback.join(" ")));
    let airflow: Vec<String> = keys.iter().filter(|k| is_airflow_key(k)).map(|k| key_str(k)).collect();
    out.push_str(&format!("airflow keys ({}): {}\n", airflow.len(), airflow.join(" ")));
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
        // The usual case (an M5 Max Studio): PSTR has a reading.
        assert_eq!(pick(&[(b"PSTR", 84.3), (b"PDTR", 79.5), (b"PD0R", 79.5)]), Some(84.3));
        // A laptop on battery: PDTR ≈ 0, PSTR as usual.
        assert_eq!(pick(&[(b"PSTR", 11.2), (b"PDTR", 0.0001), (b"PD0R", 0.0)]), Some(11.2));
        // Public dump of a Mac Studio (M5 Ultra): PSTR = PDTR = 0.0; only PD0R moves.
        assert_eq!(pick(&[(b"PSTR", 0.0), (b"PDTR", 0.0), (b"PD0R", 27.4)]), Some(27.4));
        // No PSTR, on battery: 0.0001 W must not be reported as the board power.
        assert_eq!(pick(&[(b"PDTR", 0.0001), (b"PD0R", 0.0)]), None);
        assert_eq!(pick(&[]), None);
    }

    #[test]
    fn missing_key_is_told_apart_from_a_failed_read() {
        // SMC exists only on real hardware; skipped in a VM / on CI.
        let Some(mut smc) = Smc::open() else { return };
        if smc.key_count() == 0 {
            return;
        }
        assert!(!smc.key_absent(b"#KEY"));
        assert!(smc.key_absent(b"Zz9q"), "a key that cannot exist must report kSMCKeyNotFound");
        // The fan result must be definite: fans → non-empty; no FNum → Some(empty).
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
    fn airflow_keys_of_other_generations() {
        // Airflow keys of the M1 generation (the generic "Apple" table of Stats / iSMC) and of the base M4 / M5.
        for k in [b"TaLP", b"TaRF", b"TaLW", b"TaRW", b"TaLR"] {
            assert!(is_airflow_key(k), "{}", key_str(k));
            assert!(!is_gpu_temp_key(k) && !is_cpu_temp_key(k));
        }
        // Same prefix but not airflow: near the Thunderbolt ports / top ambient / CPU die headroom.
        for k in [b"TaLT", b"TaRT", b"TaTP", b"Ta0P", b"Ta0p"] {
            assert!(!is_airflow_key(k), "{}", key_str(k));
        }
    }

    #[test]
    fn cpu_temp_keys_across_generations() {
        // The CPU core keys of each generation in Stats values.swift.
        let m1: [&[u8; 4]; 10] = [b"Tp09", b"Tp0T", b"Tp01", b"Tp05", b"Tp0D", b"Tp0H", b"Tp0L", b"Tp0P", b"Tp0X", b"Tp0b"];
        let m2: [&[u8; 4]; 6] = [b"Tp1h", b"Tp1t", b"Tp1p", b"Tp1l", b"Tp0f", b"Tp0j"];
        let m3_m4: [&[u8; 4]; 6] = [b"Te05", b"Te0L", b"Te0P", b"Te0S", b"Te09", b"Te0H"];
        let m5_m6: [&[u8; 4]; 6] = [b"Tp00", b"Tp0O", b"Tp0y", b"Tp0m", b"Te07", b"Te0i"];
        for k in m1.iter().chain(&m2).chain(&m3_m4).chain(&m5_m6) {
            assert!(is_cpu_temp_key(k), "{}", key_str(k));
            assert!(!is_gpu_temp_key(k) && !is_airflow_key(k));
        }
        // Not CPU cores: M1 power-delivery ICs (TpD*), GPU (Tg*), M3 Tf* (CPU and GPU share the prefix),
        // TPD* with a capital P, memory / SSD / airflow.
        for k in [b"TpD0", b"TpDX", b"Tg05", b"Tg0D", b"Tf04", b"Tf14", b"TPD0", b"Tm02", b"Ts0P", b"TaLP", b"PSTR"] {
            assert!(!is_cpu_temp_key(k), "{}", key_str(k));
        }
    }

    #[test]
    fn gpu_key_prefix() {
        // M1: Tg05 / Tg0D / Tg0L / Tg0T (m1Gen in Stats values.swift).
        for k in [b"Tg05", b"Tg0D", b"Tg0L", b"Tg0T"] {
            assert!(is_gpu_temp_key(k));
        }
        assert!(is_gpu_temp_key(b"Tg0G"));
        assert!(!is_gpu_temp_key(b"Tp01"));
        assert!(!is_gpu_temp_key(b"Tf14"));
    }
}

/// Dumps the registry properties of the candidate SMC / HPM services and picks out the fan / rpm keys.
pub unsafe fn probe_ioreport_fan() -> String {
    use crate::ffi::cf::*;
    use crate::ffi::iokit::*;
    let mut report = String::new();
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
