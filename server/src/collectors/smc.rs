//! AppleSMC：exelban/stats 协议（SMC/smc.swift 实测移植）。
//! selector 恒 2，操作码在 data8：9=readKeyInfo（result 0x84=key 不存在）、5=readBytes、8=readIndex。
//! macOS 27：AppleSMC 匹配到 AppleSMCKeysEndpoint/AppleSMCClient，selector 2 全拒 → available=false。
//! macOS ≤26：老 AppleSMC user client，全量可用。key 表数据化（server/data/smc_keys.toml）。

use std::collections::HashMap;

use crate::ffi::iokit::*;
use crate::types::FanMetrics;

/// key 表数据化（DESIGN §4）：server/data/smc_keys.toml，按 hw.model 前缀选平台
const SMC_KEYS_TOML: &str = include_str!("../../data/smc_keys.toml");

#[derive(serde::Deserialize)]
struct KeysToml {
    platform: std::collections::BTreeMap<String, PlatformKeys>,
}

#[derive(serde::Deserialize)]
struct PlatformKeys {
    #[serde(default)]
    models: Vec<String>,
    #[serde(default)]
    cpu_temps: Vec<String>,
    #[serde(default)]
    gpu_temps: Vec<String>,
    #[serde(default)]
    mem_temps: Vec<String>,
}

fn select_platform_keys() -> Option<PlatformKeys> {
    let model = crate::ffi::mach::sysctl_str("hw.model").unwrap_or_default();
    let parsed: KeysToml = toml::from_str(SMC_KEYS_TOML).ok()?;
    for (_, p) in parsed.platform {
        if p.models.iter().any(|m| model.starts_with(m.as_str())) {
            return Some(p);
        }
    }
    None
}

#[repr(C)]
#[derive(Clone, Copy)]
struct SMCKeyData {
    key: u32,               // 0x00 大端 4cc
    vers: [u8; 6],          // 0x04
    pad0: [u8; 2],          // 0x0A
    p_version: u16,         // 0x0C
    p_length: u16,          // 0x0E
    cpu_p_limit: u32,       // 0x10
    gpu_p_limit: u32,       // 0x14
    mem_p_limit: u32,       // 0x18
    data_size: u32,         // 0x1C keyInfo.dataSize
    data_type: u32,         // 0x20 keyInfo.dataType (4cc)
    data_attributes: u8,    // 0x24
    pad1: [u8; 3],          // 0x25
    padding: u16,           // 0x28
    result: u8,             // 0x2A
    status: u8,             // 0x2B
    data8: u8,              // 0x2C 操作码
    pad2: [u8; 3],          // 0x2D
    data32: u32,            // 0x30
    bytes: [u8; 32],        // 0x34
} // 0x54 = 84

const _: () = assert!(std::mem::size_of::<SMCKeyData>() == 84);

const SEL_KERNEL_INDEX: u32 = 2;
const OP_READ_BYTES: u8 = 5;
const OP_READ_INDEX: u8 = 8;
const OP_READ_KEY_INFO: u8 = 9;
const RESULT_KEY_NOT_FOUND: u8 = 0x84;

pub struct SmcCollector {
    conn: io_connect_t,
    pub available: bool,
    pub detail: String,
    pub key_count: usize,
    /// 枚举出的温度 key（T* 前缀）与风扇 key
    temp_keys: Vec<(String, String)>, // (key, 名称)
    fan_count: u32,
    info_cache: HashMap<u32, (u32, u32)>, // key → (dataSize, dataType)
    initialized: bool,
}

fn key4(s: &str) -> u32 {
    let b = s.as_bytes();
    if b.len() < 4 {
        return 0;
    }
    ((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | b[3] as u32
}

fn key4str(k: u32) -> String {
    let b = [(k >> 24) as u8, (k >> 16) as u8, (k >> 8) as u8, k as u8];
    String::from_utf8_lossy(&b).into_owned()
}

impl SmcCollector {
    pub fn new() -> Self {
        let mut me = Self {
            conn: 0,
            available: false,
            detail: String::new(),
            key_count: 0,
            temp_keys: Vec::new(),
            fan_count: 0,
            info_cache: HashMap::new(),
            initialized: false,
        };
        unsafe {
            let svc = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, io_service_matching("AppleSMC"));
            if svc == 0 {
                me.detail = "no AppleSMC service".into();
                return me;
            }
            let mut conn: io_connect_t = 0;
            let kr = IOServiceOpen(svc, mach_task_self(), 0, &mut conn);
            IOObjectRelease(svc);
            if kr != 0 {
                me.detail = format!("IOServiceOpen failed kr=0x{:x}", kr as u32);
                return me;
            }
            me.conn = conn;
            // 探测：读 #KEY（stats 协议两步）
            match me.read_key_raw("#KEY") {
                Ok((size, dtype, bytes)) if size > 0 => {
                    me.available = true;
                    me.detail = "SMC online".into();
                    let count = decode_value(&dtype, &bytes) as u32;
                    me.key_count = count as usize;
                    // 优先用 toml key 表（按 hw.model 匹配），否则泛枚举 T* key
                    if let Some(pk) = select_platform_keys() {
                        me.detail = format!("SMC online (key table: {} temps)", pk.cpu_temps.len() + pk.gpu_temps.len() + pk.mem_temps.len());
                        for k in pk.cpu_temps.iter().chain(pk.gpu_temps.iter()).chain(pk.mem_temps.iter()) {
                            if let Ok((size, dtype, bytes)) = me.read_key_raw(k) {
                                if size > 0 {
                                    let v = decode_value(&dtype, &bytes);
                                    if v.is_finite() && v > 0.0 && v < 120.0 {
                                        me.temp_keys.push((k.clone(), format!("SMC {}", k)));
                                    }
                                }
                            }
                        }
                    } else {
                        me.enumerate_keys(count);
                    }
                }
                Ok(_) => {
                    me.detail = "SMC responded but #KEY empty (AppleSMCClient on macOS 27?)".into();
                }
                Err(e) => {
                    me.detail = format!("SMC probe failed: {} (macOS 27 AppleSMCClient rejects legacy protocol)", e);
                }
            }
        }
        me
    }

    unsafe fn call(&self, input: &SMCKeyData, output: &mut SMCKeyData) -> anyhow::Result<()> {
        let mut osz = std::mem::size_of::<SMCKeyData>();
        *output = std::mem::zeroed();
        let kr = IOConnectCallStructMethod(
            self.conn,
            SEL_KERNEL_INDEX,
            input as *const SMCKeyData as *const libc::c_void,
            std::mem::size_of::<SMCKeyData>(),
            output as *mut SMCKeyData as *mut libc::c_void,
            &mut osz,
        );
        if kr != 0 {
            anyhow::bail!("kr=0x{:x}", kr as u32);
        }
        Ok(())
    }

    /// 两步读：keyInfo(9) → bytes(5)。返回 (dataSize, dataType, bytes)
    unsafe fn read_key_raw(&self, name: &str) -> anyhow::Result<(u32, u32, [u8; 32])> {
        let k = key4(name);
        // keyInfo
        let mut inBuf: SMCKeyData = std::mem::zeroed();
        inBuf.key = k;
        inBuf.data8 = OP_READ_KEY_INFO;
        let mut out: SMCKeyData = std::mem::zeroed();
        self.call(&inBuf, &mut out)?;
        if out.result == RESULT_KEY_NOT_FOUND {
            anyhow::bail!("key not found");
        }
        if out.result != 0 {
            anyhow::bail!("result=0x{:02x}", out.result);
        }
        let size = out.data_size;
        let dtype = out.data_type;
        // bytes
        let mut inBuf2: SMCKeyData = std::mem::zeroed();
        inBuf2.key = k;
        inBuf2.data_size = size;
        inBuf2.data_type = dtype;
        inBuf2.data8 = OP_READ_BYTES;
        let mut out2: SMCKeyData = std::mem::zeroed();
        self.call(&inBuf2, &mut out2)?;
        if out2.result == RESULT_KEY_NOT_FOUND {
            anyhow::bail!("key not found (bytes)");
        }
        if out2.result != 0 {
            anyhow::bail!("result=0x{:02x} (bytes)", out2.result);
        }
        Ok((size, dtype, out2.bytes))
    }

    unsafe fn enumerate_keys(&mut self, count: u32) {
        for i in 0..count {
            let mut inBuf: SMCKeyData = std::mem::zeroed();
            inBuf.data8 = OP_READ_INDEX;
            inBuf.data32 = i;
            let mut out: SMCKeyData = std::mem::zeroed();
            if self.call(&inBuf, &mut out).is_err() || out.result != 0 {
                continue;
            }
            let name = key4str(out.key);
            let first = name.chars().next().unwrap_or(' ');
            match first {
                'T' => {
                    // 温度候选：读值过滤 0<v<120
                    if let Ok((size, dtype, bytes)) = self.read_key_raw(&name) {
                        if size > 0 {
                            let v = decode_value(&dtype, &bytes);
                            if v.is_finite() && v > 0.0 && v < 120.0 {
                                self.temp_keys.push((name.clone(), format!("SMC {}", name)));
                            }
                        }
                    }
                }
                'F' => {
                    if name == "FNum" {
                        if let Ok((size, dtype, bytes)) = self.read_key_raw("FNum") {
                            if size > 0 {
                                self.fan_count = decode_value(&dtype, &bytes) as u32;
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    pub fn sample(&mut self) -> (Vec<(String, f64)>, Vec<FanMetrics>) {
        if !self.available || self.conn == 0 {
            return (Vec::new(), Vec::new());
        }
        let mut temps = Vec::new();
        for (key, name) in &self.temp_keys {
            if let Ok((size, dtype, bytes)) = unsafe { self.read_key_raw(key) } {
                if size > 0 {
                    let v = decode_value(&dtype, &bytes);
                    if v.is_finite() && v > 0.0 && v < 120.0 {
                        temps.push((name.clone(), v));
                    }
                }
            }
        }
        let mut fans = Vec::new();
        for i in 0..self.fan_count {
            let k = format!("F{}Ac", i);
            if let Ok((size, dtype, bytes)) = unsafe { self.read_key_raw(&k) } {
                if size > 0 {
                    let rpm = decode_value(&dtype, &bytes);
                    if rpm.is_finite() && rpm > 0.0 {
                        fans.push(FanMetrics { name: format!("Fan {}", i), rpm: rpm as u32 });
                    }
                }
            }
        }
        (temps, fans)
    }
}

/// stats 的 SMC 值解码（smc.swift getValue）
fn decode_value(data_type: &u32, bytes: &[u8; 32]) -> f64 {
    let t = key4str(*data_type);
    let b = bytes;
    let u16v = ((b[0] as u16) << 8) | b[1] as u16;
    let s16v = u16v as i16;
    match t.as_str() {
        "ui8" => b[0] as f64,
        "ui16" => u16v as f64,
        "ui32" => {
            (((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | b[3] as u32) as f64
        }
        "sp1e" => u16v as f64 / 16384.0,
        "sp3c" => u16v as f64 / 4096.0,
        "sp4b" => u16v as f64 / 2048.0,
        "sp5a" => u16v as f64 / 1024.0,
        "sp69" => u16v as f64 / 512.0,
        "sp78" => s16v as f64 / 256.0,
        "sp87" => s16v as f64 / 128.0,
        "sp96" => s16v as f64 / 64.0,
        "spa5" => u16v as f64 / 32.0,
        "spb4" => s16v as f64 / 16.0,
        "spf0" => s16v as f64,
        "flt " => {
            let mut arr = [0u8; 4];
            arr.copy_from_slice(&b[..4]);
            f32::from_le_bytes(arr) as f64
        }
        "fpe2" => (((b[0] as i32) << 6) + (b[1] as i32 >> 2)) as f64,
        "fp2e" => {
            let m = b[0] as i8 as f64;
            let e = (b[1] << 4) as i8 >> 4;
            m * 2f64.powi(e as i32)
        }
        _ => f64::NAN,
    }
}