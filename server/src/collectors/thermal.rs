//! 热状态：NSProcessInfo.thermalState（objc 运行时裸 msg_send，FEATURE-ROADMAP R2.1 #4）。
//! 0=nominal 1=fair 2=serious 3=critical。与内存压力 dispatch source 是两套独立信号。

use libc::{c_char, c_void};

extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend(receiver: *mut c_void, selector: *mut c_void, ...) -> isize;
}

/// 返回 "nominal" | "fair" | "serious" | "critical"；取不到 → "nominal"（保守）。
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