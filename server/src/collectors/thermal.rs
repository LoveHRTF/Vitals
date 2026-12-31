//! Thermal state: NSProcessInfo.thermalState through a raw objc msg_send.
//! 0 = nominal, 1 = fair, 2 = serious, 3 = critical. Independent of the memory-pressure dispatch source.

use libc::{c_char, c_void};

extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend(receiver: *mut c_void, selector: *mut c_void, ...) -> isize;
}

/// Returns "nominal" | "fair" | "serious" | "critical"; "nominal" when the state cannot be read.
pub fn thermal_state() -> String {
    unsafe {
        let cls = objc_getClass(b"NSProcessInfo\0".as_ptr() as *const c_char);
        if cls.is_null() {
            return "nominal".into();
        }
        let sel_pi = sel_registerName(b"processInfo\0".as_ptr() as *const c_char);
        let pi = objc_msgSend(cls, sel_pi) as *mut c_void;
        if pi.is_null() {
            return "nominal".into();
        }
        let sel_ts = sel_registerName(b"thermalState\0".as_ptr() as *const c_char);
        let state = objc_msgSend(pi, sel_ts);
        match state {
            1 => "fair".into(),
            2 => "serious".into(),
            3 => "critical".into(),
            _ => "nominal".into(),
        }
    }
}