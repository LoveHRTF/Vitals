//! IOKit FFI：IOService、IOConnectCallStructMethod、IOPS 电池、IOHID 事件系统、proc_pid_rusage

use libc::{c_char, c_int, c_void, size_t};

use super::cf::{CFDictionaryRef, CFTypeRef};
use super::mach::kern_return_t;

pub type io_object_t = u32;
pub type io_connect_t = u32;
pub type io_iterator_t = u32;
pub type io_service_t = u32;

/// kIOMainPortDefault（macOS 12+；旧名 kIOMasterPortDefault = MACH_PORT_NULL = 0）
pub const K_IO_MAIN_PORT_DEFAULT: u32 = 0;

extern "C" {
    pub fn IOServiceGetMatchingService(port: u32, matching: CFTypeRef) -> io_service_t;
    pub fn IOServiceNameMatching(name: *const c_char) -> io_service_t;
    pub fn IOServiceGetMatchingServices(port: u32, matching: CFTypeRef, iterator: *mut io_iterator_t) -> kern_return_t;
    pub fn IOIteratorNext(iterator: io_iterator_t) -> io_object_t;
    pub fn IOObjectRelease(obj: io_object_t) -> kern_return_t;
    pub fn IOServiceOpen(service: io_object_t, task: u32, conn_type: u32, connect: *mut io_connect_t) -> kern_return_t;
    pub fn IOServiceClose(connect: io_connect_t) -> kern_return_t;
    pub fn IOConnectCallStructMethod(
        connection: io_connect_t,
        selector: u32,
        input_struct: *const c_void,
        input_struct_cnt: size_t,
        output_struct: *mut c_void,
        output_struct_cnt: *mut size_t,
    ) -> kern_return_t;
    pub fn IORegistryEntryCreateCFProperty(
        entry: io_object_t,
        key: CFTypeRef,
        alloc: CFTypeRef,
        options: u32,
    ) -> CFTypeRef;
    pub fn IORegistryEntryGetName(entry: io_object_t, name: *mut c_char) -> kern_return_t;
    pub fn IORegistryEntryCreateCFProperties(
        entry: io_object_t,
        props: *mut CFTypeRef,
        alloc: CFTypeRef,
        options: u32,
    ) -> kern_return_t;
    pub fn IOObjectGetClass(obj: io_object_t, buf: *mut c_char, buf_size: u32) -> kern_return_t;
    pub fn IORegistryEntryGetParentEntry(entry: io_object_t, plane: *const c_char, parent: *mut io_object_t) -> kern_return_t;
    pub fn IORegistryEntryGetChildIterator(entry: io_object_t, plane: *const c_char, iter: *mut io_iterator_t) -> kern_return_t;

    // IOReport（Apple Silicon 传感器/风扇通道）
    pub fn IOReportCreateSubscription(
        service: io_service_t,
        matching: CFTypeRef,
        update_freq: *const c_void,
        client: io_connect_t,
        handler: *const c_void,
        context: *const c_void,
        options: u32,
    ) -> io_object_t;
    pub fn IOReportCopyAllChannels(subscription: io_object_t, alloc: CFTypeRef) -> CFTypeRef; // CFArrayRef
    pub fn IOReportChannelGetChannelName(channel: CFTypeRef) -> CFTypeRef; // CFStringRef
    pub fn IOReportChannelGetGroup(channel: CFTypeRef) -> CFTypeRef; // CFStringRef
    pub fn IOReportCopyChannelsInGroup(
        service: io_service_t,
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
pub fn io_matching_services(class: &str) -> Vec<io_object_t> {
    unsafe {
        let mut it: io_iterator_t = 0;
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

/// 注册表服务名
pub fn io_entry_name(obj: io_object_t) -> String {
    let mut buf = [0u8; 128];
    let rc = unsafe { IORegistryEntryGetName(obj, buf.as_mut_ptr() as *mut c_char) };
    if rc == 0 {
        let n = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..n]).into_owned()
    } else {
        String::new()
    }
}