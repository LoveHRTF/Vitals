//! IOKit FFI: IOService, IOConnectCallStructMethod, IOReport, IOPS (battery), the IOHID event system.

use libc::{c_char, c_void, size_t};

use super::cf::{CFDictionaryRef, CFTypeRef};
use super::mach::KernReturn;

pub type IoObject = u32;
pub type IoConnect = u32;
pub type IoIterator = u32;
pub type IoService = u32;

/// kIOMainPortDefault (macOS 12+; formerly kIOMasterPortDefault) = MACH_PORT_NULL = 0.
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

    pub fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
    pub fn IOPSCopyPowerSourcesList(blob: CFTypeRef) -> CFTypeRef; // CFArrayRef
    pub fn IOPSGetPowerSourceDescription(blob: CFTypeRef, ps: CFTypeRef) -> CFDictionaryRef;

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

/// IOServiceMatching(class) → CFDictionary. The caller owns it; IOServiceGetMatchingService(s) consume it.
pub fn io_service_matching(class: &str) -> CFTypeRef {
    // The name must be NUL-terminated, and `&str::as_ptr` is not.
    let c = std::ffi::CString::new(class).expect("IOServiceMatching: interior NUL");
    unsafe { IOServiceMatching(c.as_ptr()) }
}

extern "C" {
    fn IOServiceMatching(name: *const c_char) -> CFTypeRef;
}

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

/// The registry entry at a path (e.g. "IODeviceTree:/cpus"); 0 when it does not exist. The caller must IOObjectRelease it.
pub fn io_entry_from_path(path: &str) -> IoObject {
    let c = std::ffi::CString::new(path).expect("registry path: interior NUL");
    unsafe { IORegistryEntryFromPath(K_IO_MAIN_PORT_DEFAULT, c.as_ptr()) }
}

/// The direct children of an entry in a plane. The caller must IOObjectRelease each one.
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

/// A property as a string. Device tree strings are CFData (NUL-terminated bytes); other planes mostly use CFString.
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

/// A property as an integer: a CFNumber, or little-endian bytes (1–8 of them) in the device tree.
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