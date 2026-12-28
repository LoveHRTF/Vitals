//! 温度：HID AppleVendor 传感器（macOS 27 上 SMC 不可用时的主温度路径，Stats 同款）。
//! page 0xff00 usage 0x05 = 温度传感器；event type 15；值 = °C。
//! 分组：PMU tdie* → cpu（取 max 做 CPU 温度卡）；PMU tdev* → gpu（推断）；
//!       gas gauge battery → battery；NAND → nand；PMU tcal → other。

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
                let group = if name.starts_with("PMU tdie") {
                    "cpu"
                } else if name.starts_with("PMU tdev") {
                    "gpu"
                } else if name.contains("battery") || name.contains("gauge") {
                    "battery"
                } else if name.contains("NAND") {
                    "nand"
                } else {
                    "other"
                };
                out.push(TempSensor { name, temp_c: v, group: group.into() });
            }
        }
        out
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