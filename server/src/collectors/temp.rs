//! Temperature: HID AppleVendor sensors (the main temperature source, as in Stats).
//! Usage page 0xff00, usage 0x05 = temperature sensor; event type 15; the value is °C.
//! Groups come from classify(), by keyword (tdie / pACC / eACC → cpu, a name with "GPU" → gpu, …);
//! tdev counts as GPU only when there is no explicit GPU sensor.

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

// SAFETY: the HID client / service pointers are only touched by the tick thread, through Mutex<CollectorSet>.
unsafe impl Send for TempCollector {}
unsafe impl Sync for TempCollector {}

impl TempCollector {
    pub fn new() -> Self {
        unsafe {
            let client = IOHIDEventSystemClientCreate(std::ptr::null_mut());
            if client.is_null() {
                return Self { client: std::ptr::null_mut(), services: Vec::new(), names: Vec::new(), last_discovery: None };
            }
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
        // What tdev ("device") measures is undocumented. Without any explicit GPU sensor it is treated as the GPU.
        if !out.iter().any(|t| t.group == "gpu") {
            for t in out.iter_mut().filter(|t| t.group == "tdev") {
                t.group = "gpu".into();
            }
        }
        out
    }
}

/// Sensor name → group. Names differ between SoC generations, so this matches keywords, not fixed prefixes:
/// - M3: "PMU tdie1" (CPU die), "PMU tdev1", "PMU tcal", "gas gauge battery", "NAND CH0 temp"
/// - other generations: "PMU2 tdie1", "pACC MTR Temp Sensor0", "eACC MTR Temp Sensor0",
///   "GPU MTR Temp Sensor1", "SOC MTR Temp Sensor0"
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
        assert_eq!(classify("PMU2 tdie3"), "cpu"); // a "PMU tdie" prefix match would miss this
        assert_eq!(classify("pACC MTR Temp Sensor0"), "cpu");
        assert_eq!(classify("eACC MTR Temp Sensor2"), "cpu");
        assert_eq!(classify("GPU MTR Temp Sensor1"), "gpu"); // in "other" the GPU temperature would be lost
        assert_eq!(classify("PMU tdev1"), "tdev");
        assert_eq!(classify("PMU2 tdev4"), "tdev");
        assert_eq!(classify("gas gauge battery"), "battery");
        assert_eq!(classify("NAND CH0 temp"), "nand");
        assert_eq!(classify("PMU tcal"), "other");
    }

    #[test]
    fn m1_generation_sensor_names() {
        // HID sensor names of the M1 generation (HIDSensorsList in Stats values.swift; the HID path of macmon also
        // knows only pACC / eACC / GPU MTR). CPU and GPU both have explicitly named sensors, so no tdie / tdev
        // guessing is needed.
        for n in ["pACC MTR Temp Sensor2", "pACC MTR Temp Sensor9", "eACC MTR Temp Sensor0", "eACC MTR Temp Sensor3"] {
            assert_eq!(classify(n), "cpu", "{n}");
        }
        for n in ["GPU MTR Temp Sensor1", "GPU MTR Temp Sensor4"] {
            assert_eq!(classify(n), "gpu", "{n}");
        }
        // Sensors with readings that are neither CPU nor GPU: SoC, Neural Engine, image signal processor, power manager.
        for n in ["SOC MTR Temp Sensor0", "ANE MTR Temp Sensor1", "ISP MTR Temp Sensor5", "PMGR SOC Die Temp Sensor0"] {
            assert_eq!(classify(n), "other", "{n}");
        }
        assert_eq!(classify("PMU tdev3"), "tdev");
        assert_eq!(classify("NAND CH0 temp"), "nand");
    }
}

// Mutable-dictionary and CFNumber constructors that cf.rs does not wrap.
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