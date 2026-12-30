//! 温度：HID AppleVendor 传感器（macOS 27 上 SMC 不可用时的主温度路径，Stats 同款）。
//! page 0xff00 usage 0x05 = 温度传感器；event type 15；值 = °C。
//! 分组见 classify()：按关键词（tdie/pACC/eACC → cpu，名字含 GPU → gpu，…）；
//! tdev 只在没有明确 GPU 传感器时才当作 GPU。

use std::time::{Duration, Instant};

use crate::ffi::cf::*;
use crate::ffi::iokit::*;
use crate::types::TempSensor;

const EVENT_TYPE_TEMPERATURE: i64 = 15;
const REDISCOVER: Duration = Duration::from_secs(60);

pub struct TempCollector {
    client: CFTypeRef,
    services: Vec<CFTypeRef>,
    names: Vec<String>,
    last_discovery: Option<Instant>,
}

// HID client/service 指针只被 tick 线程经 Mutex<CollectorSet> 单线程访问
unsafe impl Send for TempCollector {}
unsafe impl Sync for TempCollector {}

impl TempCollector {
    pub fn new() -> Self {
        unsafe {
            let client = IOHIDEventSystemClientCreate(std::ptr::null_mut());
            if client.is_null() {
                return Self { client: std::ptr::null_mut(), services: Vec::new(), names: Vec::new(), last_discovery: None };
            }
            // matching: PrimaryUsagePage=0xff00, PrimaryUsage=0x05
            let dict = CFDictionaryCreateMutable(
                std::ptr::null_mut(),
                2,
                std::ptr::addr_of!(kCFTypeDictionaryKeyCallBacks) as *const libc::c_void,
                std::ptr::addr_of!(kCFTypeDictionaryValueCallBacks) as *const libc::c_void,
            );
            let k_page = cfstr("PrimaryUsagePage");
            let v_page = CFNumberCreate(std::ptr::null_mut(), 11 /*kCFNumberLongLongType*/, &0xff00i64 as *const i64 as *const libc::c_void);
            CFDictionarySetValue(dict, k_page, v_page);
            let k_usage = cfstr("PrimaryUsage");
            let v_usage = CFNumberCreate(std::ptr::null_mut(), 11, &5i64 as *const i64 as *const libc::c_void);
            CFDictionarySetValue(dict, k_usage, v_usage);
            IOHIDEventSystemClientSetMatching(client, dict);
            CFRelease(dict);
            CFRelease(k_page);
            CFRelease(k_usage);
            CFRelease(v_page);
            CFRelease(v_usage);
            Self { client, services: Vec::new(), names: Vec::new(), last_discovery: None }
        }
    }

    fn discover(&mut self) {
        if self.client.is_null() {
            return;
        }
        unsafe {
            let svcs = IOHIDEventSystemClientCopyServices(self.client);
            if svcs.is_null() {
                return;
            }
            self.services.clear();
            self.names.clear();
            let n = CFArrayGetCount(svcs);
            for i in 0..n {
                let svc = CFArrayGetValueAtIndex(svcs, i);
                if svc.is_null() {
                    continue;
                }
                let k = cfstr("Product");
                let p = IOHIDServiceClientCopyProperty(svc, k);
                CFRelease(k);
                let name = if !p.is_null() {
                    let s = cf_to_string(p);
                    CFRelease(p);
                    s
                } else {
                    format!("sensor-{}", i)
                };
                self.services.push(svc);
                self.names.push(name);
            }
            CFRelease(svcs);
            self.last_discovery = Some(Instant::now());
        }
    }

    pub fn sample(&mut self) -> Vec<TempSensor> {
        let need = match self.last_discovery {
            None => true,
            Some(t) => t.elapsed() >= REDISCOVER,
        };
        if need {
            self.discover();
        }
        let mut out = Vec::new();
        if self.services.is_empty() {
            return out;
        }
        unsafe {
            for (i, &svc) in self.services.iter().enumerate() {
                let name = self.names.get(i).cloned().unwrap_or_default();
                let ev = IOHIDServiceClientCopyEvent(svc, EVENT_TYPE_TEMPERATURE, 0, 0);
                if ev.is_null() {
                    continue;
                }
                let v = IOHIDEventGetFloatValue(ev, (EVENT_TYPE_TEMPERATURE as u64) << 16);
                CFRelease(ev);
                if !(v.is_finite() && v > -50.0 && v < 150.0) {
                    continue;
                }
                let group = classify(&name);
                out.push(TempSensor { name, temp_c: v, group: group.into() });
            }
        }
        // tdev（"device"）是谁的温度没有文档；没有任何明确的 GPU 传感器时沿用旧行为把它当 GPU
        if !out.iter().any(|t| t.group == "gpu") {
            for t in out.iter_mut().filter(|t| t.group == "tdev") {
                t.group = "gpu".into();
            }
        }
        out
    }
}

/// 传感器名 → 分组。不同 SoC 代际命名不同，这里按关键词而不是固定前缀：
/// - M3："PMU tdie1"（CPU 裸片）、"PMU tdev1"、"PMU tcal"、"gas gauge battery"、"NAND CH0 temp"
/// - 其他代际见过："PMU2 tdie1"、"pACC MTR Temp Sensor0"、"eACC MTR Temp Sensor0"、
///   "GPU MTR Temp Sensor1"、"SOC MTR Temp Sensor0"
pub fn classify(name: &str) -> &'static str {
    let n = name.to_ascii_lowercase();
    if n.contains("gpu") {
        "gpu"
    } else if n.contains("battery") || n.contains("gauge") {
        "battery"
    } else if n.contains("nand") {
        "nand"
    } else if n.contains("tdie") || n.contains("pacc") || n.contains("eacc") || n.contains("sacc") || n.contains("cpu") {
        "cpu"
    } else if n.contains("tdev") {
        "tdev"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use super::classify;

    #[test]
    fn classifies_sensor_names_across_generations() {
        assert_eq!(classify("PMU tdie1"), "cpu");
        assert_eq!(classify("PMU2 tdie3"), "cpu"); // 旧代码 starts_with("PMU tdie") 会漏
        assert_eq!(classify("pACC MTR Temp Sensor0"), "cpu");
        assert_eq!(classify("eACC MTR Temp Sensor2"), "cpu");
        assert_eq!(classify("GPU MTR Temp Sensor1"), "gpu"); // 旧代码归到 other → GPU 温度消失
        assert_eq!(classify("PMU tdev1"), "tdev");
        assert_eq!(classify("PMU2 tdev4"), "tdev");
        assert_eq!(classify("gas gauge battery"), "battery");
        assert_eq!(classify("NAND CH0 temp"), "nand");
        assert_eq!(classify("PMU tcal"), "other");
    }

    #[test]
    fn m1_generation_sensor_names() {
        // M1 这一代 HID 传感器的名字（Stats values.swift 的 HIDSensorsList；macmon 的 HID 路径也只认
        // pACC / eACC / GPU MTR 这三种）。CPU 与 GPU 都有名字明确的传感器，所以不需要靠 tdie / tdev 猜。
        for n in ["pACC MTR Temp Sensor2", "pACC MTR Temp Sensor9", "eACC MTR Temp Sensor0", "eACC MTR Temp Sensor3"] {
            assert_eq!(classify(n), "cpu", "{n}");
        }
        for n in ["GPU MTR Temp Sensor1", "GPU MTR Temp Sensor4"] {
            assert_eq!(classify(n), "gpu", "{n}");
        }
        // 有读数但不归 CPU / GPU：SoC、神经引擎、图像处理器、电源管理芯片
        for n in ["SOC MTR Temp Sensor0", "ANE MTR Temp Sensor1", "ISP MTR Temp Sensor5", "PMGR SOC Die Temp Sensor0"] {
            assert_eq!(classify(n), "other", "{n}");
        }
        assert_eq!(classify("PMU tdev3"), "tdev");
        assert_eq!(classify("NAND CH0 temp"), "nand");
    }
}

// CFDictionary/CFNumber 构造（cf.rs 未包的可变字典 API）
extern "C" {
    fn CFDictionaryCreateMutable(
        alloc: *mut libc::c_void,
        capacity: isize,
        key_callbacks: *const libc::c_void,
        value_callbacks: *const libc::c_void,
    ) -> *mut libc::c_void;
    fn CFDictionarySetValue(dict: *mut libc::c_void, key: *mut libc::c_void, value: *mut libc::c_void);
    fn CFNumberCreate(alloc: *mut libc::c_void, the_type: libc::c_int, pointer: *const libc::c_void) -> *mut libc::c_void;

    static kCFTypeDictionaryKeyCallBacks: [u8; 40];
    static kCFTypeDictionaryValueCallBacks: [u8; 40];
}