//! Raw-pointer CoreFoundation FFI. The externs are written by hand to avoid version conflicts with the core-foundation crate.

use libc::{c_char, c_int, c_void, size_t};

pub type CFStringRef = *mut c_void;
pub type CFArrayRef = *mut c_void;
pub type CFDictionaryRef = *mut c_void;
pub type CFNumberRef = *mut c_void;
pub type CFBooleanRef = *mut c_void;
pub type CFTypeRef = *mut c_void;
pub type CFAllocatorRef = *mut c_void;
pub type CFTypeID = u64;

pub const KCF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
pub const KCF_NUMBER_DOUBLE_TYPE: c_int = 13;
pub const KCF_NUMBER_SINT64_TYPE: c_int = 4;

extern "C" {
    pub fn CFDataGetTypeID() -> CFTypeID;
    pub fn CFDataGetLength(data: CFTypeRef) -> isize;
    pub fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
}

/// Copies the bytes of a CFData. None when the value is not a CFData.
pub fn cf_data_bytes(v: CFTypeRef) -> Option<Vec<u8>> {
    if v.is_null() || unsafe { CFGetTypeID(v) != CFDataGetTypeID() } {
        return None;
    }
    unsafe {
        let len = CFDataGetLength(v).max(0) as usize;
        let ptr = CFDataGetBytePtr(v);
        if ptr.is_null() {
            return Some(Vec::new());
        }
        Some(std::slice::from_raw_parts(ptr, len).to_vec())
    }
}

extern "C" {
    pub fn CFStringCreateWithCString(
        alloc: CFAllocatorRef,
        c_str: *const c_char,
        encoding: u32,
    ) -> CFStringRef;
    pub fn CFStringGetCString(str: CFStringRef, buf: *mut c_char, buf_size: size_t, encoding: u32) -> bool;
    pub fn CFStringCreateWithFormat(alloc: CFAllocatorRef, format: *const c_void, ...);

    pub fn CFArrayGetCount(arr: CFArrayRef) -> isize;
    pub fn CFArrayGetValueAtIndex(arr: CFArrayRef, idx: isize) -> CFTypeRef;

    pub fn CFDictionaryGetCount(dict: CFDictionaryRef) -> isize;
    pub fn CFDictionaryGetKeysAndValues(
        dict: CFDictionaryRef,
        keys: *mut *mut c_void,
        values: *mut *mut c_void,
    );
    pub fn CFDictionaryGetValue(dict: CFDictionaryRef, key: CFTypeRef) -> CFTypeRef;

    pub fn CFNumberGetValue(num: CFNumberRef, type_: c_int, ptr: *mut c_void) -> bool;

    pub fn CFGetTypeID(obj: CFTypeRef) -> CFTypeID;
    pub fn CFArrayGetTypeID() -> CFTypeID;
    pub fn CFDictionaryGetTypeID() -> CFTypeID;
    pub fn CFStringGetTypeID() -> CFTypeID;
    pub fn CFNumberGetTypeID() -> CFTypeID;
    pub fn CFBooleanGetTypeID() -> CFTypeID;
    pub fn CFBooleanGetValue(boolean: CFBooleanRef) -> bool;
    pub fn CFRelease(obj: CFTypeRef);
}

/// The caller must CFRelease the result.
pub fn cfstr(s: &str) -> CFStringRef {
    let c = std::ffi::CString::new(s).expect("CFString: interior NUL");
    unsafe { CFStringCreateWithCString(std::ptr::null_mut(), c.as_ptr(), KCF_STRING_ENCODING_UTF8) }
}

/// CFString → String. The caller keeps ownership of `s`.
pub fn cf_to_string(s: CFStringRef) -> String {
    if s.is_null() {
        return String::new();
    }
    let mut buf = vec![0u8; 512];
    let ok = unsafe {
        CFStringGetCString(
            s,
            buf.as_mut_ptr() as *mut c_char,
            buf.len(),
            KCF_STRING_ENCODING_UTF8,
        )
    };
    if ok {
        let n = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..n]).into_owned()
    } else {
        String::new()
    }
}

pub fn cf_number_f64(n: CFTypeRef) -> Option<f64> {
    if n.is_null() {
        return None;
    }
    let mut v: f64 = 0.0;
    let ok = unsafe { CFNumberGetValue(n as CFNumberRef, KCF_NUMBER_DOUBLE_TYPE, &mut v as *mut f64 as *mut c_void) };
    if ok {
        Some(v)
    } else {
        None
    }
}

pub fn cf_number_u64(n: CFTypeRef) -> Option<u64> {
    cf_number_f64(n).map(|v| v as u64)
}

pub fn cf_dict_string(dict: CFDictionaryRef, key: &str) -> Option<String> {
    if dict.is_null() {
        return None;
    }
    let k = cfstr(key);
    let v = unsafe { CFDictionaryGetValue(dict, k as CFTypeRef) };
    unsafe { CFRelease(k) };
    if v.is_null() || unsafe { CFGetTypeID(v) } != unsafe { CFStringGetTypeID() } {
        return None;
    }
    Some(cf_to_string(v))
}

pub fn cf_dict_number(dict: CFDictionaryRef, key: &str) -> Option<f64> {
    if dict.is_null() {
        return None;
    }
    let k = cfstr(key);
    let v = unsafe { CFDictionaryGetValue(dict, k as CFTypeRef) };
    unsafe { CFRelease(k) };
    if v.is_null() {
        return None;
    }
    if unsafe { CFGetTypeID(v) } == unsafe { CFNumberGetTypeID() } {
        return cf_number_f64(v);
    }
    if unsafe { CFGetTypeID(v) } == unsafe { CFBooleanGetTypeID() } {
        return Some(if unsafe { CFBooleanGetValue(v as CFBooleanRef) } {
            1.0
        } else {
            0.0
        });
    }
    None
}