//! IOKit FFI：IOService、IOConnectCallStructMethod、IOPS 电池、IOHID 事件系统、proc_pid_rusage

use libc::{c_char, c_void, size_t};

use super::cf::{CFDictionaryRef, CFTypeRef};
use super::mach::KernReturn;

pub type IoObject = u32;
pub type IoConnect = u32;
pub type IoIterator = u32;
pub type IoService = u32;

/// kIOMainPortDefault（macOS 12+；旧名 kIOMasterPortDefault = MACH_PORT_NULL = 0）
pub const K_IO_MAIN_PORT_DEFAULT: u32 = 0;

extern "C" {
    pub fn IOServiceGetMatchingService(port: u32, matching: CFTypeRef) -> IoService;
    pub fn IOServiceNameMatching(name: *const c_char) -> IoService;
    pub fn IOServiceGetMatchingServices(port: u32, matching: CFTypeRef, iterator: *mut IoIterator) -> KernReturn;
    pub fn IOIteratorNext(iterator: IoIterator) -> IoObject;
    pub fn IOObjectRelease(obj: IoObject) -> KernReturn;
    pub fn IOServiceOpen(service: IoObject, task: u32, conn_type: u32, connect: *mut IoConnect) -> KernReturn;
    pub fn IOServiceClose(connect: IoConnect) -> KernReturn;
    pub fn IOConnectCallStructMethod(
        connection: IoConnect,
        selector: u32,
        input_struct: *const c_void,
        input_struct_cnt: size_t,
        output_struct: *mut c_void,
        output_struct_cnt: *mut size_t,
    ) -> KernReturn;
    pub fn IORegistryEntryCreateCFProperty(
        entry: IoObject,
        key: CFTypeRef,
        alloc: CFTypeRef,
        options: u32,
    ) -> CFTypeRef;
    pub fn IORegistryEntryGetName(entry: IoObject, name: *mut c_char) -> KernReturn;
    pub fn IORegistryEntryCreateCFProperties(
        entry: IoObject,
        props: *mut CFTypeRef,
        alloc: CFTypeRef,
        options: u32,
    ) -> KernReturn;
    pub fn IOObjectGetClass(obj: IoObject, buf: *mut c_char, buf_size: u32) -> KernReturn;
    pub fn IORegistryEntryGetParentEntry(entry: IoObject, plane: *const c_char, parent: *mut IoObject) -> KernReturn;
    pub fn IORegistryEntryGetChildIterator(entry: IoObject, plane: *const c_char, iter: *mut IoIterator) -> KernReturn;

    // IOReport（Apple Silicon 传感器/风扇通道）
    pub fn IOReportCreateSubscription(
        service: IoService,
        matching: CFTypeRef,
        update_freq: *const c_void,
        client: IoConnect,
        handler: *const c_void,
        context: *const c_void,
        options: u32,
    ) -> IoObject;
    pub fn IOReportCopyAllChannels(subscription: IoObject, alloc: CFTypeRef) -> CFTypeRef; // CFArrayRef
    pub fn IOReportChannelGetChannelName(channel: CFTypeRef) -> CFTypeRef; // CFStringRef
    pub fn IOReportChannelGetGroup(channel: CFTypeRef) -> CFTypeRef; // CFStringRef
    pub fn IOReportCopyChannelsInGroup(
        service: IoService,
        group: CFTypeRef,
        channel_type: CFTypeRef,
        options: u32,
    ) -> CFTypeRef; // CFArrayRef

    // IOPowerSources（电池）
    pub fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
    pub fn IOPSCopyPowerSourcesList(blob: CFTypeRef) -> CFTypeRef; // CFArrayRef
    pub fn IOPSGetPowerSourceDescription(blob: CFTypeRef, ps: CFTypeRef) -> CFDictionaryRef;

    // IOHID 事件系统（Apple Vendor 温度/电电流传感器）
    pub fn IOHIDEventSystemClientCreate(alloc: CFTypeRef) -> CFTypeRef;
    pub fn IOHIDEventSystemClientSetMatching(client: CFTypeRef, matching: CFDictionaryRef);
    pub fn IOHIDEventSystemClientCopyServices(client: CFTypeRef) -> CFTypeRef; // CFArrayRef
    pub fn IOHIDServiceClientCopyProperty(service: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    pub fn IOHIDServiceClientCopyEvent(
        service: CFTypeRef,
        event_type: i64,
        options: i64,
        range: i64,
    ) -> CFTypeRef;
    pub fn IOHIDEventGetFloatValue(event: CFTypeRef, field: u64) -> f64;

    pub fn mach_task_self() -> u32;
}

/// IOServiceMatching("Class") → CFDictionary（调用方 CFRelease）
pub fn io_service_matching(class: &str) -> CFTypeRef {
    // IOServiceMatching 在 IOKitLib.h：CFMutableDictionaryRef IOServiceMatching(const char *name)
    // 注意必须 NUL 结尾（&str 的 as_ptr 不带 NUL！）
    let c = std::ffi::CString::new(class).expect("IOServiceMatching: interior NUL");
    unsafe { IOServiceMatching(c.as_ptr()) }
}

extern "C" {
    fn IOServiceMatching(name: *const c_char) -> CFTypeRef;
}

/// 迭代器收集服务列表
pub fn io_matching_services(class: &str) -> Vec<IoObject> {
    unsafe {
        let mut it: IoIterator = 0;
        let matching = io_service_matching(class);
        if IOServiceGetMatchingServices(K_IO_MAIN_PORT_DEFAULT, matching, &mut it) != 0 {
            return Vec::new();
        }
        let mut out = Vec::new();
        loop {
            let obj = IOIteratorNext(it);
            if obj == 0 {
                break;
            }
            out.push(obj);
        }
        IOObjectRelease(it);
        out
    }
}

extern "C" {
    pub fn IORegistryEntryFromPath(port: u32, path: *const c_char) -> IoObject;
}

/// 按路径取注册表条目（如 "IODeviceTree:/cpus"）；0 = 不存在。调用方 IOObjectRelease。
pub fn io_entry_from_path(path: &str) -> IoObject {
    let c = std::ffi::CString::new(path).expect("registry path: interior NUL");
    unsafe { IORegistryEntryFromPath(K_IO_MAIN_PORT_DEFAULT, c.as_ptr()) }
}

/// 某个 plane 下的直接子条目（调用方逐个 IOObjectRelease）
pub fn io_entry_children(entry: IoObject, plane: &str) -> Vec<IoObject> {
    let c = std::ffi::CString::new(plane).expect("plane: interior NUL");
    let mut it: IoIterator = 0;
    if entry == 0 || unsafe { IORegistryEntryGetChildIterator(entry, c.as_ptr(), &mut it) } != 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    loop {
        let obj = unsafe { IOIteratorNext(it) };
        if obj == 0 {
            break;
        }
        out.push(obj);
    }
    unsafe { IOObjectRelease(it) };
    out
}

fn io_entry_property(entry: IoObject, key: &str) -> CFTypeRef {
    let k = super::cf::cfstr(key);
    let v = unsafe { IORegistryEntryCreateCFProperty(entry, k, std::ptr::null_mut(), 0) };
    unsafe { super::cf::CFRelease(k) };
    v
}

/// 属性读成字符串。设备树里的字符串是 CFData（NUL 结尾的字节），其他 plane 多是 CFString。
pub fn io_entry_string(entry: IoObject, key: &str) -> Option<String> {
    use super::cf::*;
    let v = io_entry_property(entry, key);
    if v.is_null() {
        return None;
    }
    let out = if let Some(bytes) = cf_data_bytes(v) {
        let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
        std::str::from_utf8(&bytes[..end]).ok().map(str::to_owned)
    } else if unsafe { CFGetTypeID(v) == CFStringGetTypeID() } {
        Some(cf_to_string(v))
    } else {
        None
    };
    unsafe { CFRelease(v) };
    out.filter(|s| !s.is_empty())
}

/// 属性读成整数：CFNumber，或设备树的小端字节（1–8 字节）。
pub fn io_entry_u64(entry: IoObject, key: &str) -> Option<u64> {
    use super::cf::*;
    let v = io_entry_property(entry, key);
    if v.is_null() {
        return None;
    }
    let out = if let Some(bytes) = cf_data_bytes(v) {
        if bytes.is_empty() || bytes.len() > 8 {
            None
        } else {
            let mut buf = [0u8; 8];
            buf[..bytes.len()].copy_from_slice(&bytes);
            Some(u64::from_le_bytes(buf))
        }
    } else if unsafe { CFGetTypeID(v) == CFNumberGetTypeID() } {
        cf_number_u64(v)
    } else {
        None
    };
    unsafe { CFRelease(v) };
    out
}

/// 注册表服务名
pub fn io_entry_name(obj: IoObject) -> String {
    let mut buf = [0u8; 128];
    let rc = unsafe { IORegistryEntryGetName(obj, buf.as_mut_ptr() as *mut c_char) };
    if rc == 0 {
        let n = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..n]).into_owned()
    } else {
        String::new()
    }
}